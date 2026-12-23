import { connect } from './client.ts';
import { migrateAll } from './migrations.ts';

const { db, close } = connect();
try {
  await migrateAll(db, { withoutSearch: process.argv.includes('--without-search') });
  console.log('数据库结构已更新');
} finally {
  await close();
}
