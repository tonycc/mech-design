// 安装时和 mech-design setup-code 用：生成首次配置要填的初始化码，以前的随之失效
import { connect, describeError, newSetupCode, UserError } from '@mech-design/server';

const { db, close } = connect();
try {
  console.log(await newSetupCode(db));
} catch (e) {
  console.error(e instanceof UserError ? e.message : describeError(e));
  // 3 表示已经有平台负责人账号，不用再配置
  process.exitCode = e instanceof UserError ? 3 : 1;
} finally {
  await close();
}
