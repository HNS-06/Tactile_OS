const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const pty = require('node-pty');
const si = require('systeminformation');
const os = require('os');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(cors());
app.use(express.static(__dirname));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'TactileOS.html'));
});

// The root virtual dir maps to this project's directory natively
const ROOT_DIR = __dirname;
function resolvePath(p) {
    // Map virtual paths like "root" or "root/folder" to ROOT_DIR
    const rel = p.startsWith('root') ? p.substring(4) : p;
    // ensure no directory traversal attacks
    if(rel.includes('..')) return ROOT_DIR;
    return path.join(ROOT_DIR, rel);
}

wss.on('connection', (ws) => {
    const shell = os.platform() === 'win32' ? 'cmd.exe' : 'bash';
    const ptyProcess = pty.spawn(shell, [], {
        name: 'xterm-color',
        cols: 80,
        rows: 24,
        cwd: process.env.USERPROFILE,
        env: process.env
    });

    ptyProcess.onData((data) => {
        if(ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pty_data', data }));
        }
    });

    // Send initial greeting
    ws.send(JSON.stringify({ type: 'pty_data', data: '\x1b[32m[TactileOS Dual-Process Engine Bridge Active]\x1b[0m\r\n' }));

    const telemetryInterval = setInterval(async () => {
        try {
            const cpu = await si.currentLoad();
            const mem = await si.mem();
            const battery = await si.battery();
            if(ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({
                    type: 'telemetry_data',
                    data: {
                        cpuLoad: cpu.currentLoad,
                        memUsed: mem.active,
                        memTotal: mem.total,
                        isCharging: battery.isCharging || battery.hasBattery === false,
                        acConnected: battery.acConnected
                    }
                }));
            }
        } catch (err) {
            console.error(err);
        }
    }, 3000);

    ws.on('message', async (message) => {
        let msg;
        try { msg = JSON.parse(message); } catch(e){ return; }

        try {
            if (msg.type === 'pty_in') {
                const cmd = msg.data.trim();
                if (cmd === 'ipscan') {
                    ptyProcess.write('ipconfig /all\r');
                } else if (cmd === 'portscan') {
                    ptyProcess.write('netstat -ano\r');
                } else {
                    ptyProcess.write(msg.data);
                }
            }
            else if (msg.type === 'fs_read_dir') {
                const targetPath = resolvePath(msg.path);
                if(fs.existsSync(targetPath)) {
                    const items = fs.readdirSync(targetPath, { withFileTypes: true });
                    const fullChildrenData = [];
                    for(let item of items) {
                        try {
                            const stat = fs.statSync(path.join(targetPath, item.name));
                            fullChildrenData.push({
                                name: item.name,
                                type: item.isDirectory() ? 'dir' : 'file',
                                size: item.isDirectory() ? '' : (stat.size / 1024).toFixed(1) + 'KB',
                                modified: stat.mtime.toISOString().split('T')[0]
                            });
                        } catch(e){}
                    }
                    ws.send(JSON.stringify({ type: 'fs_dir_data', path: msg.path, fullChildrenData }));
                } else {
                    ws.send(JSON.stringify({ type: 'fs_dir_data', path: msg.path, fullChildrenData: [], error: 'Path not found' }));
                }
            }
            else if (msg.type === 'fs_read_file') {
                const targetPath = resolvePath(msg.path);
                if(fs.existsSync(targetPath)) {
                    const content = fs.readFileSync(targetPath, 'utf8');
                    ws.send(JSON.stringify({ type: 'fs_file_data', path: msg.path, content }));
                }
            }
            else if (msg.type === 'fs_write_file') {
                const targetPath = resolvePath(msg.path);
                fs.writeFileSync(targetPath, msg.content, 'utf8');
                ws.send(JSON.stringify({ type: 'fs_write_success', path: msg.path }));
            }
            else if (msg.type === 'fs_rename') {
                const oldP = resolvePath(msg.oldPath);
                const newP = resolvePath(msg.newPath);
                fs.renameSync(oldP, newP);
                ws.send(JSON.stringify({ type: 'fs_rename_success', oldPath: msg.oldPath }));
            }
            else if (msg.type === 'fs_delete') {
                const targetPath = resolvePath(msg.path);
                if(fs.existsSync(targetPath)) {
                    if (fs.statSync(targetPath).isDirectory()) {
                        fs.rmSync(targetPath, { recursive: true, force: true });
                    } else {
                        fs.unlinkSync(targetPath);
                    }
                }
                ws.send(JSON.stringify({ type: 'fs_delete_success', path: msg.path }));
            }
            else if (msg.type === 'fs_mkdir') {
                const targetPath = resolvePath(msg.path);
                if(!fs.existsSync(targetPath)) {
                    fs.mkdirSync(targetPath);
                }
                ws.send(JSON.stringify({ type: 'fs_write_success', path: msg.path }));
            }
            else if (msg.type === 'wifi_scan') {
                try {
                    const networks = await si.wifiNetworks();
                    ws.send(JSON.stringify({ type: 'wifi_data', networks }));
                } catch (err) {
                    ws.send(JSON.stringify({ type: 'wifi_data', networks: [] }));
                }
            }
        } catch(err) {
            console.error('WS Error:', err);
        }
    });

    ws.on('close', () => {
        ptyProcess.kill();
        clearInterval(telemetryInterval);
    });
});

const PORT = 4430;
server.listen(PORT, () => {
    console.log(`TactileOS Dual-Process Engine running via WebSocket bridge on port ${PORT}`);
});
