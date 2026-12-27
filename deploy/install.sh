#!/bin/sh
# 在服务器上安装机械设计管理平台：检查服务器，问几项设置，启动后给出网址和初始化码。
# 重复运行时沿用原来的设置和数据，不重新生成密码和密钥。全部写在函数里，最后一行才运行：没有下载全时什么也不做
set -eu

# 发布时由 release.yml 填上那一版的镜像；源代码里留空
RELEASE_IMAGE=''

usage() {
  cat <<'HELP'
用法：sh install.sh [选项]
没有给出的设置会逐项询问，直接回车使用默认值
  --host <域名或 IP>    访问地址
  --port <端口>         默认 8080
  --data <目录>         数据存放位置，默认在安装目录的 data
  --backup <目录>       备份位置，默认在安装目录的 backup
  --keep <天数>         备份保留天数，默认 30
  --cert <目录>         HTTPS 证书所在目录，里面有 fullchain.pem 和 privkey.pem
  --proxy <地址>        访问外网用的代理，如 http://10.0.0.5:3128
  --dir <目录>          安装目录，默认 /srv/mech-design
  --yes                 不询问，没有给出的都用默认值
  --skip-net-check      不检查能否访问专利网站
  --image <镜像>        使用指定的镜像
  --build               从所在的源代码构建镜像
  --project <名称>      在同一台服务器上另装一套时用，默认 mech-design-server
HELP
}

ok() { echo "✓ $1"; }
bad() { echo "✕ $1"; echo "　$2"; FAILED=1; }
stop() { echo "$1" >&2; exit 1; }
need_value() { [ "$1" -ge 2 ] || stop "$2 后面没有填写内容。运行 sh install.sh --help 查看用法"; }

parse_args() {
  HOST='' PORT='' DATA='' BACKUP='' KEEP='' CERT='' PROXY='' DIR='' IMAGE='' PROJECT=mech-design-server
  ASK=1 NET=1 BUILD='' CERT_GIVEN='' PROXY_GIVEN=''
  while [ $# -gt 0 ]; do
    case $1 in
      --yes) ASK=''; shift; continue ;;
      --skip-net-check) NET=''; shift; continue ;;
      --build) BUILD=1; shift; continue ;;
      --help | -h) usage; exit 0 ;;
    esac
    case $1 in
      --host | --port | --data | --backup | --keep | --cert | --proxy | --dir | --image | --project) need_value $# "$1" ;;
      *) usage >&2; stop "不认识的选项 $1" ;;
    esac
    case $1 in
      --host) HOST=$2 ;;
      --port) PORT=$2 ;;
      --data) DATA=$2 ;;
      --backup) BACKUP=$2 ;;
      --keep) KEEP=$2 ;;
      --cert) CERT=$2 CERT_GIVEN=1 ;;
      --proxy) PROXY=$2 PROXY_GIVEN=1 ;;
      --dir) DIR=$2 ;;
      --image) IMAGE=$2 ;;
      --project) PROJECT=$2 ;;
    esac
    shift 2
  done
  # curl … | sh 时标准输入是脚本本身，要从终端读
  if [ -n "$ASK" ] && ! (: </dev/tty) 2>/dev/null; then ASK=''; echo '没有终端可以询问，没有给出的设置都用默认值'; fi
}

is_mac() { [ "$(uname -s)" = Darwin ]; }
default_dir() { if is_mac; then echo "$HOME/mech-design"; else echo /srv/mech-design; fi; }
default_host() {
  found=''
  if is_mac; then found=$(ipconfig getifaddr en0 2>/dev/null || true)
  elif command -v hostname >/dev/null; then found=$(hostname -I 2>/dev/null | awk '{print $1}' || true); fi
  echo "${found:-localhost}"
}
time_zone() {
  zone=$(cat /etc/timezone 2>/dev/null || true)
  [ -n "$zone" ] || zone=$(readlink /etc/localtime 2>/dev/null | sed -n 's#.*zoneinfo/##p' || true)
  echo "${zone:-Asia/Shanghai}"
}
random_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
# .env 里的设置要以文件为准：终端里导出过同名变量时，docker compose 会先用终端里的
compose() (
  unset PROJECT IMAGE APP_USER HTTP_HOST HTTP_PORT DATA_DIR BACKUP_DIR BACKUP_KEEP_DAYS OUTBOUND_PROXY OUTBOUND_NO_PROXY TZ DB_PASSWORD MODEL_KEY_SECRET
  unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES
  docker compose --env-file "$DIR/.env" -f "$DIR/compose.yaml" "$@"
)
# 读出已保存的一项设置
saved() { sed -n "s/^$1='\(.*\)'\$/\1/p" "$DIR/.env"; }

# 这几项写进 .env 时用单引号
valid_text() { case $1 in *"'"* | *'
'*) return 1 ;; esac; }
valid_dir() { case $1 in /*) valid_text "$1" ;; *) return 1 ;; esac; }
valid_host() { case $1 in '' | *[!A-Za-z0-9._-]*) return 1 ;; esac; }
valid_number() { case $1 in '' | 0* | *[!0-9]* | ??????*) return 1 ;; esac; }
valid_port() { valid_number "$1" && [ "$1" -le 65535 ]; }
valid_proxy() { case $1 in '') return 0 ;; *://localhost* | *://127.* | *@localhost* | *@127.* | *'[::1]'*) return 1 ;; http://?* | https://?*) valid_text "$1" ;; *) return 1 ;; esac; }
valid_cert() { [ -z "$1" ] || { valid_dir "$1" && [ -r "$1/fullchain.pem" ] && [ -r "$1/privkey.pem" ]; }; }

port_owner() {
  if command -v ss >/dev/null; then ss -ltnpH "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p;t;s/.*/其他程序/p' | head -1
  elif command -v lsof >/dev/null; then lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | awk -v p=":$1" '/LISTEN/ && index($0, p) {print $1; exit}'; fi
}
port_free() {
  owner=$(port_owner "$1")
  [ -z "$owner" ] || { bad "端口 $1 已被 $owner 占用" '请停用它，或在命令后加 --port 换一个端口'; return 1; }
}
# 8080 被占用时换后面的
free_port() {
  if [ -z "$ASK" ]; then echo 8080; return; fi
  for p in 8080 8081 8082 8083 8084 8085; do
    if [ -z "$(port_owner "$p")" ]; then echo "$p"; return; fi
  done
  echo 8080
}
# 能连上就行，对方返回什么不管。只用这里给出的代理：终端里设的代理，装好的程序用不到
reachable() (
  unset http_proxy https_proxy all_proxy no_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY
  if command -v curl >/dev/null; then curl -sS -o /dev/null --max-time 15 ${1:+--proxy "$1"} https://patents.google.com/ 2>/dev/null
  else https_proxy=$1 wget -q -T 15 -O /dev/null https://patents.google.com/ 2>/dev/null; fi
)
check_net() {
  [ -n "$NET" ] || return 0
  if reachable "$PROXY"; then ok '可以访问专利网站'; else
    bad '不能访问 patents.google.com' '采集专利要访问外网。请让网络管理员放行，或在命令后加 --proxy 填写代理地址；以后再处理的加 --skip-net-check'
    return 1
  fi
}

PROXY_RULE='代理地址须以 http:// 或 https:// 开头，不能是 localhost 或 127.0.0.1（容器里连不上，请填服务器的内网 IP）'
# 不能直连时，把终端里设的代理作为默认值
env_proxy() {
  [ -n "$NEED_PROXY" ] || return 0
  p=${https_proxy:-${HTTPS_PROXY:-}}
  ! valid_proxy "$p" || echo "$p"
}

check_docker() {
  command -v docker >/dev/null || { bad '没有找到 Docker' '请先安装 Docker 24 以上版本，再运行同一条命令'; return 0; }
  version=$(docker version --format '{{.Server.Version}}' 2>/dev/null) || { bad 'Docker 没有运行，或当前账号不能使用' '请启动 Docker，或用 sudo 运行同一条命令'; return 0; }
  major=${version%%.*}
  case $major in '' | *[!0-9]*) major=0 ;; esac
  [ "$major" -ge 24 ] || { bad "Docker $version 版本太旧" '请升级到 Docker 24 以上版本，再运行同一条命令'; return 0; }
  docker compose version >/dev/null 2>&1 || { bad 'Docker 缺少 compose 插件' '请安装 docker-compose-plugin，再运行同一条命令'; return 0; }
  ok "Docker $version"
}
check_disk() {
  at=$1
  case $at in /*) ;; *) return 0 ;; esac
  while [ ! -d "$at" ]; do at=$(dirname "$at"); done
  free=$(df -Pk "$at" | awk 'NR==2{print int($4/1048576)}')
  if [ "$free" -ge 20 ]; then ok "硬盘剩余 $free GB"; else bad "硬盘只剩 $free GB" "$at 所在的硬盘至少要有 20 GB，请清理，或换一个数据存放位置"; fi
}

# ask <变量> <说明> <默认值> <检查> <不合格时的说法>
ask() {
  eval "value=\$$1"
  while :; do
    if [ -z "$value" ] && [ -n "$ASK" ]; then
      printf '%s%s：' "$2" "${3:+（${3}）}" >/dev/tty
      IFS= read -r value </dev/tty || stop '没有安装，服务器没有改动'
    fi
    [ -n "$value" ] || value=$3
    if "$4" "$value"; then break; fi
    [ -n "$ASK" ] || stop "${2}：${5}。没有安装，服务器没有改动"
    echo "$5" >/dev/tty
    value=''
  done
  eval "$1=\$value"
}

questions() {
  echo
  [ -z "$ASK" ] || echo '直接回车使用默认值'
  # 命令里给出的端口已经查过
  checked=$PORT
  [ -n "$ASK" ] || checked=${PORT:-8080}
  ask HOST '访问地址（域名或 IP）' "$(default_host)" valid_host '只能填域名或 IP，不带 http:// 和端口'
  while :; do
    ask PORT '端口' "$(free_port)" valid_port '端口是 1 到 65535 的数字'
    [ "$PORT" != "$checked" ] || break
    ! port_free "$PORT" || break
    PORT='' FAILED=''
  done
  data_checked=${DATA:-$DIR/data}
  while :; do
    ask DATA '数据存放位置' "$DIR/data" valid_dir '请填写以 / 开头的目录，不能有单引号'
    [ "$DATA" != "$data_checked" ] || break
    FAILED=''
    check_disk "$DATA"
    [ -n "$FAILED" ] || break
    DATA='' FAILED=''
  done
  ask BACKUP '备份位置' "$DIR/backup" valid_dir '请填写以 / 开头的目录，不能有单引号'
  ask KEEP '备份保留天数' 30 valid_number '请填写大于 0 的天数'
  if [ -n "$CERT_GIVEN" ]; then valid_cert "$CERT" || stop "${CERT} 里没有能读取的 fullchain.pem 和 privkey.pem。没有安装，服务器没有改动"
  else ask CERT 'HTTPS 证书所在目录（没有就留空）' '' valid_cert '目录里要有能读取的 fullchain.pem 和 privkey.pem'; fi
  while [ -z "$PROXY_GIVEN" ]; do
    ask PROXY '外网代理（能直连就留空）' "$(env_proxy)" valid_proxy "$PROXY_RULE"
    if [ -z "$PROXY" ]; then
      [ -z "$NEED_PROXY" ] || stop '不能访问专利网站，也没有填写代理。以后再处理的，在命令后加 --skip-net-check。没有安装，服务器没有改动'
      break
    fi
    ! check_net || break
    PROXY='' FAILED=''
  done
  if [ -d "$DATA/db" ] && [ -n "$(ls -A "$DATA/db" 2>/dev/null || echo 读不到)" ]; then
    stop "$DATA/db 里已有数据库，但 $DIR/.env 里没有它的密码。请把原来的 .env 放回 ${DIR}，或换一个数据存放位置。没有安装，服务器没有改动"
  fi
}

get_image() {
  if [ -n "$BUILD" ]; then
    src=$(cd "$(dirname "$0")/.." && pwd)
    [ -f "$src/deploy/Dockerfile" ] || stop '--build 只能在下载的源代码里使用：sh deploy/install.sh --build'
    IMAGE=${IMAGE:-mech-design:local}
    echo '正在构建镜像，第一次要几分钟'
    docker build -q -f "$src/deploy/Dockerfile" -t "$IMAGE" "$src" >/dev/null || stop "镜像没有构建成功。没有${1:-安装，服务器没有改动}"
  elif ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
    echo '正在下载程序'
    docker pull -q "$IMAGE" >/dev/null || stop "下载不了 ${IMAGE}。下载由 Docker 自己联网，不用上面填的代理；服务器要走代理的，请在 /etc/docker/daemon.json 里填写 {\"proxies\": {\"https-proxy\": \"代理地址\"}} 并重启 Docker，再运行同一条命令。没有${1:-安装，服务器没有改动}"
  fi
  ok '程序已备好'
}

# 复制一份：证书目录里常是指向别处的链接，容器里打不开
copy_cert() {
  (umask 077; cat "$CERT/fullchain.pem" >"$1/fullchain.pem"; cat "$CERT/privkey.pem" >"$1/privkey.pem")
  [ "$(id -u)" != 0 ] || chown -R 1000:1000 "$1"
}

# 从镜像里取出，和程序是同一版
write_program() {
  for f in compose.yaml mech-design; do docker run --rm --entrypoint cat "$IMAGE" "/app/deploy/server/$f" >"$DIR/$f"; done
  chmod +x "$DIR/mech-design"
}

write_files() {
  mkdir -p "$DIR" "$DATA/db" "$DATA/library" "$DATA/certs" "$BACKUP" || stop '不能建立这些目录，请用 sudo 运行同一条命令，或换一个位置'
  write_program
  [ -z "$CERT" ] || copy_cert "$DATA/certs"
  if [ "$(id -u)" = 0 ]; then
    app_user=1000:1000
    chown -R "$app_user" "$DATA/library" "$DATA/certs"
  else app_user=$(id -u):$(id -g); fi
  # 先写好再改名：写到一半中断时，不会留下缺了密码的 .env
  (umask 077; cat >"$DIR/.env.part" <<ENV
# 安装时生成。DB_PASSWORD 和 MODEL_KEY_SECRET 丢了就打不开数据库和保存的大模型密钥，请妥善保管
PROJECT='$PROJECT'
IMAGE='$IMAGE'
APP_USER='$app_user'
HTTP_HOST='$HOST'
HTTP_PORT='$PORT'
DATA_DIR='$DATA'
BACKUP_DIR='$BACKUP'
BACKUP_KEEP_DAYS='$KEEP'
OUTBOUND_PROXY='$PROXY'
# 不走代理的域名，用逗号分开。内网 IP 和不带点的主机名本来就不走
OUTBOUND_NO_PROXY=''
TZ='$(time_zone)'
DB_PASSWORD='$(random_hex 24)'
MODEL_KEY_SECRET='$(random_hex 32)'
ENV
  )
  mv "$DIR/.env.part" "$DIR/.env"
  ok '已生成数据库密码和大模型密钥的主密钥'
}

start() {
  echo '正在启动，第一次要几分钟'
  compose up -d --wait --wait-timeout 600 >/dev/null 2>"$DIR/install.log" || {
    tail -5 "$DIR/install.log" >&2
    compose logs --tail 20 portal >&2 || true
    stop "没有启动成功。排除以上问题后重新运行同一条命令，会沿用已填的设置"
  }
  rm -f "$DIR/install.log"
  # 记下已经装成功过，以后再运行不换程序
  : >"$DIR/.installed"
  ok '已启动数据库、门户和后台任务'
  if is_mac; then echo '　要开机后自动运行，请在 Docker Desktop 里设为登录时启动'
  elif ! command -v systemctl >/dev/null; then echo '　请确认 Docker 会开机启动，否则服务器重启后不会自动恢复'
  elif systemctl is-enabled -q docker 2>/dev/null; then ok '服务器重启后会自动恢复'
  else echo '✕ Docker 没有设为开机启动'; echo '　请运行 sudo systemctl enable docker，否则服务器重启后不会自动恢复'; fi
}

finish() {
  tool=$DIR/mech-design
  link=${MECH_BIN_DIR:-/usr/local/bin}/mech-design
  if [ -L "$link" ] && [ "$(readlink "$link")" = "$tool" ]; then tool=mech-design
  elif [ ! -e "$link" ] && [ ! -L "$link" ] && ln -s "$tool" "$link" 2>/dev/null; then tool=mech-design; fi
  scheme=http
  [ ! -e "$(saved DATA_DIR)/certs/fullchain.pem" ] || scheme=https
  echo
  echo "请在浏览器打开 $scheme://$(saved HTTP_HOST):$(saved HTTP_PORT)"
  status=0
  code=$(compose exec -T portal node scripts/setup-code.ts 2>/dev/null) || status=$?
  case $status in
    0) echo "初始化码 $code" ;;
    3) echo '已经配置过，请直接登录' ;;
    *) echo "没有生成初始化码，请运行 $tool setup-code" ;;
  esac
  echo "以后用 $tool 查看运行情况和日志"
}

main() {
  parse_args "$@"
  FAILED='' NEED_PROXY=''
  DIR=${DIR:-$(default_dir)}
  valid_dir "$DIR" || stop '安装目录须以 / 开头，不能有单引号'
  case $PROJECT in '' | [!a-z0-9]* | *[!a-z0-9_-]*) stop '--project 只能用小写字母、数字、- 和 _' ;; esac
  [ -n "$IMAGE$BUILD" ] || IMAGE=$RELEASE_IMAGE
  if [ -e "$DIR/.env" ]; then
    [ -r "$DIR/.env" ] || stop "读不到 $DIR/.env，请用 sudo 运行同一条命令"
    echo "$DIR 已经安装过，沿用原来的设置。要改设置，请编辑其中的 .env，再运行 $DIR/mech-design start；更换证书用 --cert"
    check_docker
    [ -z "$FAILED" ] || exit 1
    if [ ! -e "$DIR/.installed" ] && [ -n "$IMAGE$BUILD" ]; then
      # 上次没有启动成功，换成这次的程序再试
      get_image '更换程序'
      write_program
      (umask 077; sed "s|^IMAGE=.*|IMAGE='$IMAGE'|" "$DIR/.env" >"$DIR/.env.part")
      mv "$DIR/.env.part" "$DIR/.env"
    elif [ -n "$IMAGE" ] && [ "$IMAGE" != "$(saved IMAGE)" ]; then
      echo "　仍使用 $(saved IMAGE)，没有换成 ${IMAGE}"
    fi
    if [ -n "$CERT" ]; then
      valid_cert "$CERT" || stop "${CERT} 里没有能读取的 fullchain.pem 和 privkey.pem。证书没有更换"
      copy_cert "$(saved DATA_DIR)/certs"
      # 证书在门户启动时读取
      compose stop portal >/dev/null 2>&1
      ok '已更换证书'
    fi
    start
    finish
    return
  fi
  [ -n "$IMAGE$BUILD" ] || stop '没有指明用哪一版程序。请从 GitHub 的发布页下载 install.sh，或在源代码里运行 sh deploy/install.sh --build，或用 --image 指明镜像'

  echo '检查服务器'
  check_docker
  check_disk "${DATA:-$DIR}"
  if [ -n "$PORT" ] && ! valid_port "$PORT"; then bad "端口 $PORT 不正确" '端口是 1 到 65535 的数字'
  elif [ -n "$PORT" ] || [ -z "$ASK" ]; then ! port_free "${PORT:-8080}" || ok "端口 ${PORT:-8080} 可用"; fi
  if [ -n "$PROXY_GIVEN" ] && ! valid_proxy "$PROXY"; then bad "代理 $PROXY 不能用" "$PROXY_RULE"
  elif [ -n "$NET" ] && [ -n "$ASK" ] && [ -z "$PROXY_GIVEN" ] && ! reachable ''; then
    NEED_PROXY=1
    echo '　不能直接访问专利网站，稍后请填写外网代理'
  else check_net || true; fi
  if [ -z "$FAILED" ] && [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")" ]; then
    bad "这台服务器上已经装了一套 $PROJECT" "它不在 ${DIR}。请加 --dir 指明原来的安装目录；要另装一套，加 --project 换一个名称"
  fi
  if [ -n "$FAILED" ]; then echo; stop '没有安装，服务器没有改动'; fi
  questions
  echo
  get_image
  write_files
  start
  finish
}

main "$@"
