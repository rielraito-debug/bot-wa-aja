const { fork } = require('child_process');
const path = require('path');
let child = null, restarts = 0, consecutiveFailures = 0, lastStartAt = 0, stopping = false;

function launch() {
    // Start pertama langsung jalan; restart berikutnya diberi jeda
    const backoff = lastStartAt === 0 ? 0 : Math.min(5000 * Math.pow(2, Math.max(0, consecutiveFailures - 1)), 60_000);
    setTimeout(() => {
        lastStartAt = Date.now();
        child = fork(path.join(__dirname, 'index.js'), [], { execArgv: ['--expose-gc', '--max-old-space-size=350', '--max-semi-space-size=16'], stdio: 'inherit' });
        child.on('exit', (code) => {
            if (stopping || code === 78) process.exit(code || 0); // dimatikan manual / sesi logout
            const uptime = Date.now() - lastStartAt;
            if (uptime > 10 * 60_000) consecutiveFailures = 0; else consecutiveFailures++;
            console.log(`[Supervisor] Bot restart #${++restarts}`);
            launch();
        });
    }, backoff);
}

// Ctrl+C / stop dari panel: matikan bot juga, jangan dihidupkan lagi
for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
        stopping = true;
        if (!child || child.exitCode !== null || child.signalCode !== null) process.exit(0);
        child.kill(sig);
    });
}
launch();
