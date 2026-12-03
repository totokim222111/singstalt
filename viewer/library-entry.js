import { find } from './library-ui.js';

const endpoint = location.origin + '/mcp';
find('endpoint').textContent = endpoint;
find('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(endpoint);
    find('copy-result').textContent = 'MCP 주소를 복사했습니다.';
  } catch {
    find('copy-result').textContent = endpoint;
  }
});

if (location.pathname === '/trash') await import('./trash.js');
else await import('./list.js');
