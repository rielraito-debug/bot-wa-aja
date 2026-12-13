const { fork } = require('child_process');
const path = require('path');
let child = null, restarts = 0, consecutiveFailures = 0, lastStartAt = 0;

function launch() {
    const backoff = Math.min(5000 * Math.pow(2, Math.max(0, consecutiveFailures - 1)), 60_000);
    setTimeout(() => {
        lastStartAt = Date.now();
        child = fork(path.join(__dirname, 'index.js'), [], { execArgv: ['--expose-gc', '--max-old-space-size=350'], stdio: 'inherit' });
        child.on('exit', (code) => {
            const uptime = Date.now() - lastStartAt;
            if (uptime > 60_000) consecutiveFailures = 0; else consecutiveFailures++;
            console.log(`[Supervisor] Bot restart #${++restarts}`);
            launch();
        });
    }, backoff);
}
launch();