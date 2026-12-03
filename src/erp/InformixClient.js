const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const config = require('../config/env');

const parseJdbcUrl = (connStr) => {
  let host = '192.168.1.12';
  let port = '1530';
  let database = 'tbsai';
  let server = 'online';
  let uid = 'usr_backend';
  let pwd = '';

  if (connStr) {
    const hostMatch = connStr.match(/Host=([^;]+)/i);
    if (hostMatch) host = hostMatch[1].trim();

    const portMatch = connStr.match(/Service=([^;]+)/i) || connStr.match(/Port=([^;]+)/i);
    if (portMatch) port = portMatch[1].trim();

    const dbMatch = connStr.match(/Database=([^;]+)/i);
    if (dbMatch) database = dbMatch[1].trim();

    const serverMatch = connStr.match(/Server=([^;]+)/i);
    if (serverMatch) server = serverMatch[1].trim();

    const uidMatch = connStr.match(/Uid=([^;]+)/i);
    if (uidMatch) uid = uidMatch[1].trim();

    const pwdMatch = connStr.match(/Pwd=([^;]+)/i);
    if (pwdMatch) pwd = pwdMatch[1].trim();
  }

  return `jdbc:informix-sqli://${host}:${port}/${database}:INFORMIXSERVER=${server};user=${uid};password=${pwd};IFX_LOCK_MODE_WAIT=2;INFORMIXCONTIME=3;INFORMIXCONRETRY=1;`;
};

class InformixClient {
  constructor() {
    this.connStr = config.INFORMIX_CONNECTION_STRING || process.env.DB_CONNECTION_STRING || '';
    this.jdbcUrl = parseJdbcUrl(this.connStr);
    
    // Buscar lib local o en backend_supersury
    const localLib = path.resolve(__dirname, '../../lib');
    const legacyLib = path.resolve(__dirname, '../../../backend_supersury/lib');
    this.libDir = fs.existsSync(localLib) ? localLib : legacyLib;
    this.classpath = `${path.join(this.libDir, 'jdbc-4.50.10.1.jar')}${path.delimiter}${this.libDir}`;
    this._isConnected = null;
  }

  getSafeJdbcUrl() {
    return this.jdbcUrl.replace(/password=([^;]+)/i, 'password=********');
  }

  async query(sql, params = [], timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const args = [
        '-Dfile.encoding=UTF-8',
        '-cp',
        this.classpath,
        'InformixJdbcCli',
        this.jdbcUrl,
        sql,
        ...params.map(p => String(p))
      ];

      const child = spawn('java', args, {
        timeout: timeoutMs,
        windowsHide: true
      });

      const stdoutChunks = [];
      const stderrChunks = [];

      child.stdout.on('data', data => {
        stdoutChunks.push(data);
      });

      child.stderr.on('data', data => {
        stderrChunks.push(data);
      });

      child.on('close', (code, signal) => {
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');

        if (code !== 0) {
          const isTimeout = child.killed || signal === 'SIGTERM';
          const errText = stderr.trim() || (isTimeout ? `Timeout excedido (${timeoutMs}ms)` : `Exit code ${code}`);
          return reject(new Error(`Informix JDBC error: ${errText}`));
        }
        try {
          const raw = stdout.trim();
          if (!raw) return resolve([]);
          const rows = JSON.parse(raw);
          const normalized = rows.map(r => {
            const row = {};
            Object.keys(r).forEach(k => {
              row[k.toLowerCase()] = r[k] !== null && r[k] !== undefined ? (typeof r[k] === 'string' ? r[k].trim() : r[k]) : null;
            });
            return row;
          });
          resolve(normalized);
        } catch (parseErr) {
          reject(new Error(`Informix parse error: ${parseErr.message}. Output was: ${stdout.slice(0, 200)}`));
        }
      });

      child.on('error', err => {
        reject(new Error(`Informix spawn error: ${err.message}`));
      });
    });
  }

  getHostAndPort() {
    const hostMatch = this.jdbcUrl.match(/\/\/([^:]+):(\d+)/);
    if (hostMatch) {
      return { host: hostMatch[1], port: Number(hostMatch[2]) };
    }
    return { host: '192.168.1.12', port: 1530 };
  }

  async testConnection(timeoutMs = 3500, queryTimeoutMs = 15000) {
    const { host, port } = this.getHostAndPort();
    
    const isPortOpen = await new Promise(resolve => {
      const net = require('net');
      const socket = new net.Socket();
      socket.setTimeout(timeoutMs);
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('timeout', () => {
        socket.destroy();
        resolve(false);
      });
      socket.once('error', () => {
        socket.destroy();
        resolve(false);
      });
      try {
        socket.connect(port, host);
      } catch (e) {
        resolve(false);
      }
    });

    if (!isPortOpen) {
      this._isConnected = false;
      return { success: false, error: `Host no alcanzable en ${host}:${port} (timeout ${timeoutMs}ms)` };
    }

    try {
      const rows = await this.query('SELECT FIRST 1 inartcart, inartdesc FROM inart', [], queryTimeoutMs);
      this._isConnected = true;
      return { success: true, sample: rows[0] || null };
    } catch (err) {
      this._isConnected = false;
      return { success: false, error: err.message };
    }
  }

  isConnected() {
    return this._isConnected === true;
  }
}

module.exports = new InformixClient();
