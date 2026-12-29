// Fake ESC/POS printer for development: listens on TCP :9100, decodes TIS-620 text and
// prints each job as a printer would. Point settings.printers at 127.0.0.1:9100 to use it.
//   node packages/hub/tools/fake-printer.mjs [port]
import net from 'node:net';

const port = Number(process.argv[2] ?? 9100);

function decode(buf) {
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0x1b || b === 0x1d) {
      const cmd = buf[i + 1];
      if (b === 0x1b && cmd === 0x40) {
        out += '[INIT]';
        i += 1;
      } else if (b === 0x1b && cmd === 0x74) {
        out += `[CP${buf[i + 2]}]`;
        i += 2;
      } else if (b === 0x1b && cmd === 0x61) {
        out += ['[L]', '[C]', '[R]'][buf[i + 2]] ?? '';
        i += 2;
      } else if (b === 0x1b && cmd === 0x45) {
        out += buf[i + 2] ? '[B]' : '';
        i += 2;
      } else if (b === 0x1b && cmd === 0x64) {
        out += `[FEED${buf[i + 2]}]`;
        i += 2;
      } else if (b === 0x1b && cmd === 0x70) {
        out += '[DRAWER]';
        i += 4;
      } else if (b === 0x1d && cmd === 0x21) {
        const n = buf[i + 2];
        out += n ? `[x${(n >> 4) + 1}w${(n & 15) + 1}h]` : '';
        i += 2;
      } else if (b === 0x1d && cmd === 0x56) {
        out += '[CUT]';
        i += 3;
      }
      continue;
    }
    if (b === 0x0a) out += '\n';
    else if (b < 0x80) out += String.fromCharCode(b);
    else if (b >= 0xa1 && b <= 0xfb) out += String.fromCharCode(b - 0xa1 + 0x0e01);
    else out += '?';
  }
  return out;
}

const MAX_JOB_BYTES = 1024 * 1024;

net
  .createServer((socket) => {
    const chunks = [];
    let total = 0;
    socket.setTimeout(10_000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', (c) => {
      total += c.length;
      if (total > MAX_JOB_BYTES) {
        socket.destroy();
        return;
      }
      chunks.push(c);
    });
    socket.on('end', () => {
      console.log(`=== JOB ${new Date().toISOString()} ===`);
      console.log(decode(Buffer.concat(chunks)));
    });
  })
  .listen(port, '127.0.0.1', () => console.log(`fake printer on 127.0.0.1:${port}`));
