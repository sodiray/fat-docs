// Small progress helper for long-running CLI operations. TTY-aware: shows a
// live spinner that overwrites its line; non-TTY falls back to periodic
// elapsed-time prints (so output stays readable in CI, file redirects, etc.).

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const formatElapsed = (startMs) => {
  const secs = (Date.now() - startMs) / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}m${s}s`;
};

export const withProgress = async ({ label, hint, fn }) => {
  const tty = Boolean(process.stderr.isTTY);
  const start = Date.now();

  process.stderr.write(`${label}...\n`);
  if (hint) process.stderr.write(`  (${hint})\n`);

  let frameIdx = 0;
  let lastNonTtyPrint = start;

  const tick = () => {
    const elapsed = formatElapsed(start);
    if (tty) {
      const frame = SPINNER_FRAMES[(frameIdx = (frameIdx + 1) % SPINNER_FRAMES.length)];
      process.stderr.write(`\r  ${frame} ${elapsed} elapsed   `);
    } else if (Date.now() - lastNonTtyPrint >= 5000) {
      process.stderr.write(`  still working... ${elapsed} elapsed\n`);
      lastNonTtyPrint = Date.now();
    }
  };

  const timer = setInterval(tick, tty ? 100 : 1000);

  try {
    const result = await fn();
    clearInterval(timer);
    const elapsed = formatElapsed(start);
    if (tty) process.stderr.write(`\r  ✓ done in ${elapsed}           \n`);
    else process.stderr.write(`  done in ${elapsed}\n`);
    return result;
  } catch (err) {
    clearInterval(timer);
    const elapsed = formatElapsed(start);
    if (tty) process.stderr.write(`\r  ✗ failed after ${elapsed}       \n`);
    else process.stderr.write(`  failed after ${elapsed}\n`);
    throw err;
  }
};
