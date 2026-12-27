// Docker 用来判断门户能不能访问。证书是给访问地址签的，从容器里访问时不核对
import { existsSync } from 'node:fs';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { join } from 'node:path';

const secure = existsSync(join(process.env.TLS_DIR ?? '/none', 'fullchain.pem'));
const url = `${secure ? 'https' : 'http'}://127.0.0.1:${process.env.PORT ?? 8080}/api/setup`;
(secure ? https : http)(url, { rejectUnauthorized: false }, (r) => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1)).end();
