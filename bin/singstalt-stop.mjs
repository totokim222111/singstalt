import { stopServer } from '../server/daemon.js';

try {
  console.log(await stopServer() ? '싱스탈트 서버를 종료했습니다.' : '실행 중인 싱스탈트 서버가 없습니다.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
