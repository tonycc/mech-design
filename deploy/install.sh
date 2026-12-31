#!/bin/sh
# 在服务器上安装机械设计管理平台：检查服务器，问几项设置，启动后给出网址和初始化码。
# 已经安装过的，沿用原来的设置和数据升级到这一版，没有成功时退回；--restore 从备份恢复。全部写在函数里，最后一行才运行：没有下载全时什么也不做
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
  --restore <备份位置>  在新的环境里恢复最近一次备份，设置也沿用备份里的
  --at <编号>           恢复指定的一次，如 20261228-020005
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
  HOST='' PORT='' DATA='' BACKUP='' KEEP='' CERT='' PROXY='' DIR='' IMAGE='' PROJECT=mech-design-server RESTORE='' AT=''
  ASK=1 NET=1 BUILD='' CERT_GIVEN='' PROXY_GIVEN=''
  while [ $# -gt 0 ]; do
    case $1 in
      --yes) ASK=''; shift; continue ;;
      --skip-net-check) NET=''; shift; continue ;;
      --build) BUILD=1; shift; continue ;;
      --help | -h) usage; exit 0 ;;
    esac
    case $1 in
      --host | --port | --data | --backup | --keep | --cert | --proxy | --dir | --image | --project | --restore | --at) need_value $# "$1" ;;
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
      --restore) RESTORE=$2 ;;
      --at) AT=$2 ;;
    esac
    shift 2
  done
  [ -z "$BUILD" ] || [ -z "$IMAGE" ] || stop '--build 和 --image 只能用一个'
  [ -z "$AT" ] || [ -n "$RESTORE" ] || stop '--at 要和 --restore 一起用'
  # 恢复时设置都用备份里的
  [ -z "$RESTORE" ] || ASK=''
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
# USE 指明用哪个目录里的程序，默认为安装目录；TRIAL 为试运行，只有服务器自己能访问，也不运行任务
compose() (
  use=${USE:-$DIR}
  unset PROJECT IMAGE APP_USER HTTP_BIND HTTP_HOST HTTP_PORT DATA_DIR BACKUP_DIR BACKUP_KEEP_DAYS OUTBOUND_PROXY OUTBOUND_NO_PROXY TZ DB_PASSWORD MODEL_KEY_SECRET
  unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES
  if [ -n "${TRIAL:-}" ]; then HTTP_BIND=127.0.0.1:; export HTTP_BIND; fi
  docker compose --env-file "$use/.env" -f "$use/compose.yaml" "$@"
)
# saved <名称> [文件]：读出已保存的一项设置
saved() { sed -n "s/^$1='\(.*\)'\$/\1/p" "${2:-$DIR/.env}"; }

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
PDF_HOST=patentimages.storage.googleapis.com
# 能连上就行，对方返回什么不管。第二个参数是网址，不写的为专利网站。只用这里给出的代理：终端里设的代理，装好的程序用不到
reachable() (
  unset http_proxy https_proxy all_proxy no_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY
  if command -v curl >/dev/null; then curl -sS -o /dev/null --max-time 15 ${1:+--proxy "$1"} "${2:-https://patents.google.com/}" 2>/dev/null
  else https_proxy=$1 wget -q -T 15 -O /dev/null "${2:-https://patents.google.com/}" 2>/dev/null; fi
)
check_net() {
  [ -n "$NET" ] || return 0
  if reachable "$PROXY"; then
    ok '可以访问专利网站'
    # 取不到 PDF 时用保存的网页代替，不拦着安装
    reachable "$PROXY" "https://$PDF_HOST/" || echo "　不能访问 ${PDF_HOST}，专利 PDF 取不到，只能看保存的网页。需要 PDF 的，请让网络管理员放行，放行后自动补上"
  else
    bad '不能访问 patents.google.com' '采集专利要访问外网。请让网络管理员放行它和存放专利 PDF 的 patentimages.storage.googleapis.com，或在命令后加 --proxy 填写代理地址；以后再处理的加 --skip-net-check'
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
  ask BACKUP '备份位置，最好在另一块硬盘或网络存储' "$DIR/backup" valid_dir '请填写以 / 开头的目录，不能有单引号'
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
    echo '正在构建镜像，第一次要几分钟'
    built=$(BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker build -q -f "$src/deploy/Dockerfile" -t mech-design:build "$src") || stop "镜像没有构建成功。没有${1:-安装，服务器没有改动}"
    # 每次构建的名称不同，升级没有成功时才能退回原来的
    IMAGE=mech-design:local-$(printf %.12s "${built#sha256:}")
    docker tag mech-design:build "$IMAGE"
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

# write_program <目录>：从镜像里取出，和程序是同一版。取完整了再换上
write_program() {
  for f in compose.yaml mech-design; do docker run --rm --entrypoint cat "$IMAGE" "/app/deploy/server/$f" >"$1/$f.part"; done
  chmod +x "$1/mech-design.part"
  for f in compose.yaml mech-design; do mv "$1/$f.part" "$1/$f"; done
}
# use_image <原来的 .env> <新的>：只换镜像
use_image() {
  (umask 077; LINE="IMAGE='$IMAGE'" awk '/^IMAGE=/ {print ENVIRON["LINE"]; next} {print}' "$1" >"$2.part")
  mv "$2.part" "$2"
}

write_files() {
  mkdir -p "$DIR" "$DATA/db" "$DATA/library" "$DATA/certs" || stop '不能建立这些目录，请用 sudo 运行同一条命令，或换一个位置'
  write_program "$DIR"
  [ -z "$CERT" ] || copy_cert "$DATA/certs"
  # 恢复数据以前不能启动
  [ -z "$RESTORE" ] || echo "$AT" >"$DIR/.restoring"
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
OUTBOUND_NO_PROXY='${OLD_NO_PROXY:-}'
TZ='${OLD_TZ:-$(time_zone)}'
DB_PASSWORD='$(random_hex 24)'
MODEL_KEY_SECRET='${OLD_SECRET:-$(random_hex 32)}'
ENV
  )
  mv "$DIR/.env.part" "$DIR/.env"
  if [ -n "$RESTORE" ]; then ok '已生成数据库密码，大模型密钥的主密钥沿用备份里的'; else ok '已生成数据库密码和大模型密钥的主密钥'; fi
}

# 运行一次性的程序，结果从标准输出返回，出错的原因留在 install.log
once() { compose run --rm --no-deps -T "$@" 2>"$DIR/install.log" </dev/null; }
# 只留程序自己说的，不要 docker 的进度
why() { grep -v -E '^ *(Container|Network|Volume|\[\+\]) ' "$DIR/install.log" | tail -5 >&2 || true; }

# 找到要恢复的备份，沿用其中的设置
read_backup() {
  RESTORE=${RESTORE%/}
  valid_dir "$RESTORE" || stop '备份位置须以 / 开头，不能有单引号'
  STORE=$RESTORE/$PROJECT/store
  [ -r "$STORE" ] || stop "$RESTORE 里没有 $PROJECT 的备份，或当前账号不能读取。请填写安装时的备份位置，或用 sudo 运行；另装过一套的，用 --project 指明名称"
  [ -n "$AT" ] || AT=$(ls "$STORE" | grep -E '^[0-9]{8}-[0-9]{6}$' | sort | tail -1)
  [ -n "$AT" ] && [ -r "$STORE/$AT/settings.env" ] || stop "$RESTORE 里没有${AT:+编号为 $AT 的}备份"
  old=$STORE/$AT/settings.env
  HOST=${HOST:-$(saved HTTP_HOST "$old")} PORT=${PORT:-$(saved HTTP_PORT "$old")} DATA=${DATA:-$(saved DATA_DIR "$old")} KEEP=${KEEP:-$(saved BACKUP_KEEP_DAYS "$old")}
  [ -n "$PROXY_GIVEN" ] || PROXY=$(saved OUTBOUND_PROXY "$old")
  PROXY_GIVEN=1 BACKUP=$RESTORE
  OLD_NO_PROXY=$(saved OUTBOUND_NO_PROXY "$old") OLD_TZ=$(saved TZ "$old") OLD_SECRET=$(saved MODEL_KEY_SECRET "$old")
  ok "恢复备份 ${AT}，数据存放在 $DATA"
}
check_backup() {
  echo '正在核对备份'
  docker run --rm --user 0 -e BACKUP_STORE=/backup --mount "type=bind,source=$STORE,target=/backup,readonly" "$IMAGE" node scripts/restore.ts --check "$AT" || stop '没有恢复，服务器没有改动'
  ok '备份完整'
}
restore_data() {
  echo '正在恢复'
  "$DIR/mech-design" prepare-backup
  # 从别处拷来的备份，归属可能不同
  store=$(saved BACKUP_DIR)/$(saved PROJECT)/store
  [ "$(id -u)" != 0 ] || chown -R "$(saved APP_USER)" "$store" || stop "不能更改 $store 里文件的归属，没有恢复。处理好以后重新运行同一条命令"
  compose up -d --wait db >/dev/null 2>"$DIR/install.log" || { why; stop '数据库没有启动，没有恢复。排除以上问题后重新运行同一条命令'; }
  result=$(once -e RESTORE_CERTS=/restored-certs -v "$(saved DATA_DIR)/certs:/restored-certs" jobs node scripts/restore.ts "$(cat "$DIR/.restoring")") || { why; stop '没有恢复成功。排除以上问题后重新运行同一条命令'; }
  [ -z "$CERT" ] || copy_cert "$(saved DATA_DIR)/certs"
  rm "$DIR/.restoring"
  ok '已恢复，数据库和原件都已核对'
  echo "$result" | sed 's/^/　/'
  echo '　以后也备份到这里；原来的那套如果还在运行，会停止备份，请给它换一个备份位置'
}

# 门户能访问，后台任务也一直在运行
healthy() {
  compose up -d --wait --wait-timeout 600 >/dev/null 2>"$DIR/install.log" || return 1
  sleep "${MECH_SETTLE:-8}"
  [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$(compose ps -aq jobs)")" = 'true 0' ]
}
# copy_program <从> <到>
copy_program() {
  for f in .env compose.yaml mech-design; do cp -p "$1/$f" "$2/$f.part"; mv "$2/$f.part" "$2/$f"; done
}

# 升级和退回在后台独立做完：断开连接或关掉终端都不会停在半路，这里只显示进度
boot() { cat /proc/sys/kernel/random/boot_id 2>/dev/null || /usr/sbin/sysctl -n kern.bootsessionuuid; }
running() { [ -r "$DIR/.upgrade.pid" ] && [ "$(sed 1d "$DIR/.upgrade.pid")" = "$(boot)" ] && kill -0 "$(sed -n 1p "$DIR/.upgrade.pid")" 2>/dev/null; }
detached() {
  rm -f "$DIR/.upgrade.status"
  : >"$DIR/upgrade.log"
  id=$(boot)
  # 转到后台的一瞬间按的 Ctrl+C 先记下，开始显示进度时再取消；不记的话前台直接退出，升级却照样进行
  early=''
  trap 'early=1' INT
  # 单独一组，按 Ctrl+C 时不会打断它
  set -m 2>/dev/null || true
  (
    trap '' INT HUP TERM
    trap 'echo $? >"$DIR/.upgrade.status"' EXIT
    "$@"
  ) >"$DIR/upgrade.log" 2>&1 </dev/null &
  { echo $!; echo "$id"; } >"$DIR/.upgrade.pid"
  set +m 2>/dev/null || true
  follow
}
follow() {
  trap cancel INT
  [ -z "${early:-}" ] || cancel
  shown=0
  while :; do
    going=''
    [ -e "$DIR/.upgrade.status" ] || ! running || going=1
    lines=$(wc -l <"$DIR/upgrade.log")
    if [ "$lines" -gt "$shown" ]; then sed -n "$((shown + 1)),${lines}p" "$DIR/upgrade.log"; shown=$((lines)); fi
    [ -n "$going" ] || break
    sleep "${MECH_SETTLE:-1}" || true
  done
  trap - INT
  rm -f "$DIR/.upgrade.pid"
  [ "$(cat "$DIR/.upgrade.status" 2>/dev/null)" = 0 ] || exit 1
}
# 建立 .upgrade/go 的一方说了算：升级先建的就不能取消，这里先建的就不升级
cancel() {
  if mkdir "$DIR/.upgrade/go" 2>/dev/null; then stop '已取消，仍使用原来的版本。后台任务做完手上的以后会自动接着运行'; fi
  echo '已经开始更换，不能取消，请等它做完'
}

# 升级的中间状态都在 .upgrade：new 是新版程序，old 是旧版程序；有 backup 时已经开始更换，里面是更换前那次备份的编号
clear_upgrade() { rm -f "$DIR/.upgrade/backup"; rm -rf "$DIR/.upgrade"; }
stop_app() { compose stop portal jobs >/dev/null 2>&1 && [ -z "$(compose ps -q --status running portal jobs)" ]; }
go_back() {
  up=$DIR/.upgrade
  echo '正在退回原来的版本'
  USE=$up/new
  if ! stop_app || ! compose up -d --wait db >/dev/null 2>"$DIR/install.log" || ! once jobs node scripts/restore.ts "$(cat "$up/backup")" >/dev/null; then
    why
    stop "没有退回成功，内容都在备份 $(cat "$up/backup") 里。排除以上问题后重新运行同一条命令，会先退回再升级"
  fi
  USE=''
  copy_program "$up/old" "$DIR"
  # 从这里起旧版会写入新内容，不能再退回一次
  clear_upgrade
  compose up -d --wait --wait-timeout 600 >/dev/null 2>"$DIR/install.log" || { why; stop "程序和内容已退回，但没有启动成功。排除以上问题后运行 $DIR/mech-design start"; }
  rm -f "$DIR/install.log"
  ok "已退回 $(saved IMAGE)，内容和升级前一样"
}
# give_up <原因>：还没有更换，重新启动原来的版本
give_up() {
  USE=''
  compose up -d --wait >/dev/null 2>&1 || stop "$1；原来的版本也没有启动，请运行 $DIR/mech-design start"
  clear_upgrade
  stop "$1，仍使用原来的版本"
}

version_of() { echo "${1##*:}" | sed -n 's/^v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$/\1/p'; }
upgrade() {
  up=$DIR/.upgrade
  before=$(saved IMAGE)
  from=$(version_of "$before") to=$(version_of "$IMAGE")
  if [ -n "$from" ] && [ -n "$to" ] && [ "$from" != "$to" ] && [ "$(printf '%s\n' "$from" "$to" | sort -V | tail -1)" = "$from" ]; then
    stop "正在使用 v$from，不能换成更早的 v$to"
  fi
  if [ -n "$ASK" ]; then
    printf '%s' "从 $before 升级到 ${IMAGE}？升级时暂时不能访问，会先等正在运行的任务做完（Y/n）：" >/dev/tty
    IFS= read -r answer </dev/tty || answer=n
    case $answer in '' | [Yy]*) ;; *) stop '没有升级' ;; esac
  fi
  # 从源代码构建的已经备好
  [ -n "$BUILD" ] || get_image '升级，正在用的不受影响'
  rm -rf "$up"
  (umask 077; mkdir -p "$up/new" "$up/old")
  copy_program "$DIR" "$up/old"
  use_image "$DIR/.env" "$up/new/.env"
  write_program "$up/new"
  "$up/new/mech-design" prepare-backup || stop '没有升级，正在用的不受影响'
  USE=$up/new
  once jobs node scripts/backup.ts --check >/dev/null || { why; stop '没有升级，正在用的不受影响'; }
  USE=''
  echo '等正在运行的任务做完，最多 1 小时；按 Ctrl+C 取消。断开连接不影响升级，再运行同一条命令可以接着看进度'
  detached replace
}
replace() {
  compose stop -t 3600 jobs >/dev/null 2>&1 || true
  mkdir "$up/go" 2>/dev/null || give_up '已取消'
  echo '正在备份，这时起暂时不能访问'
  stop_app || give_up '门户或后台任务停不下来，没有升级'
  USE=$up/new
  name=$(once jobs node scripts/backup.ts) && [ -n "$name" ] || { why; give_up '没有备份成功，没有升级'; }
  USE=''
  ok "已备份，编号 $name"
  echo "$name" >"$up/backup.part"
  mv "$up/backup.part" "$up/backup"

  echo '正在换成新版并试运行'
  copy_program "$up/new" "$DIR"
  TRIAL=1
  if ! healthy; then
    why
    compose logs --tail 20 portal jobs || true
    TRIAL=''
    echo '✕ 新版没有启动成功'
    go_back
    stop '没有升级'
  fi
  TRIAL=''
  # 试运行通过，以后写入的内容要保留，不再退回
  clear_upgrade
  ok "已升级到 $IMAGE"
  start
}
# 装成功过，或已经建了账号：第一次启动太慢时没有记下装成功，后来也可能一直在用
in_use() { [ -e "$DIR/.installed" ] || [ "$(compose exec -T db psql -U postgres -d mech_design -Atc 'select exists (select 1 from users)' 2>/dev/null </dev/null)" = t ]; }

start() {
  # v0.1.0 还不能备份
  ! grep -q prepare-backup "$DIR/mech-design" || "$DIR/mech-design" prepare-backup || stop '没有启动。排除以上问题后重新运行同一条命令，会沿用已填的设置'
  if [ -e "$DIR/.installed" ]; then echo '正在启动'; else echo '正在启动，第一次要几分钟'; fi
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
    [ -z "$RESTORE" ] || [ -e "$DIR/.restoring" ] || stop "$DIR 已经安装过，不能恢复到这里。请换一个安装目录，或先停用并移走原来的"
    echo "$DIR 已经安装过，沿用原来的设置。要改设置，请编辑其中的 .env，再运行 $DIR/mech-design start；更换证书用 --cert"
    check_docker
    [ -z "$FAILED" ] || exit 1
    if running; then
      echo '上次的升级还在进行，接着显示进度'
      follow
      finish
      return
    fi
    if [ -e "$DIR/.upgrade/backup" ]; then echo '上次升级没有做完'; detached go_back; fi
    if ! in_use && [ -n "$IMAGE$BUILD" ]; then
      # 上次没有启动成功，换成这次的程序再试
      get_image '更换程序'
      write_program "$DIR"
      use_image "$DIR/.env" "$DIR/.env"
    elif [ -z "$CERT" ] && [ -n "$IMAGE$BUILD" ]; then
      [ -z "$BUILD" ] || get_image '升级，正在用的不受影响'
      if [ "$IMAGE" != "$(saved IMAGE)" ]; then upgrade; finish; return; fi
      ok "已经是 $IMAGE"
    fi
    if [ -e "$DIR/.restoring" ]; then restore_data; CERT=''; fi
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
  [ -z "$RESTORE" ] || read_backup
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
  [ -z "$RESTORE" ] || check_backup
  write_files
  [ -z "$RESTORE" ] || restore_data
  start
  finish
}

main "$@"
