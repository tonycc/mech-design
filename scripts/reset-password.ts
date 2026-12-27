// 忘记密码时在本机或服务器上重设：换成随机密码，原来的登录全部失效
import { connect, describeError, resetPasswordLocally, UserError } from '@mech-design/server';

const [username, ...rest] = process.argv.slice(2);
if (!username || rest.length) {
  console.error('用法：pnpm accounts:reset <账号>，安装后用 mech-design reset-password <账号>');
  process.exit(1);
}
const { db, close } = connect();
try {
  console.log(`账号 ${username} 的新密码：${await resetPasswordLocally(db, username)}\n只显示这一次，请登录后修改`);
} catch (e) {
  console.error(e instanceof UserError ? e.message : describeError(e));
  process.exitCode = 1;
} finally {
  await close();
}
