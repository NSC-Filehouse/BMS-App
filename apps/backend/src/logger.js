const fs = require('fs');
const path = require('path');

// get ENV Parameters
const logIsOn = process.env.LOGGING === 'true';
const logToConsole = process.env.LOG_CONSOLE === 'true';
const logLevel = parseInt(process.env.LOG_LEVEL, 10) || 0;
const logFilePath = process.env.LOG_FILE_PATH && process.env.LOG_FILE_PATH !== '' ? process.env.LOG_FILE_PATH : path.join(__dirname, 'log.txt');
const retention = Number(process.env.LOG_EXPIRATION_DAYS);
const logExpirationDays = Number.isSafeInteger(retention) && retention > 0 ? retention : 7;

function localDay(now) {
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

// Log levels
const logLevels = {
  0: 'DEBUG',
  1: 'INFO',
  2: 'WARN',
  3: 'ERROR',
  4: 'CRITICAL'
};

// Read log level from environment variable
const currentLogLevel = logLevel;

class Logger {
  constructor() {
    this.logIsOn = logIsOn;
    this.day = null;
    this.lastWarning = 0;
  }

  formatMessage(level, ...messages) {
    const timestamp = new Date().toLocaleString();
    const logLevelStr = logLevels[level] || 'DEBUG';
    return `${timestamp} [${logLevelStr}] ${messages.join(' ')}\n`;
  }

  log(level, ...messages) {
    if (!this.logIsOn || level < currentLogLevel) return;
    const logMessage = this.formatMessage(level, ...messages);

    const today = localDay(new Date());
    if (this.day !== today) {
      this.day = today;
      void this.cleanUpLogs();
    }
    fs.appendFile(logFilePath + '.' + today + '.log', logMessage, (err) => {
      if (err) this.reportFailure(err);
    });

    // Write to console if logToConsole is true
    if (logToConsole) {
      if (level >= 3) {
        console.error(logMessage.trim());
      } else {
        console.log(logMessage.trim());
      }
    }
  }

  request(method, url, status, ms) {
    const level = status >= 500 ? 3 : status >= 400 ? 2 : ms >= 2000 ? 1 : 0;
    if (!this.logIsOn || level < currentLogLevel) return;
    this.log(level, `${method} ${url.split('?', 1)[0]} -> ${status} (${ms}ms)`);
  }

  debug(...messages) {
    this.log(0, ...messages);
  }

  info(...messages) {
    this.log(1, ...messages);
  }

  warning(...messages) {
    this.log(2, ...messages);
  }

  warn(...messages) {
    this.warning(...messages);
  }

  error(message, error) {
    this.log(3, error === undefined ? message : `${message} - ${error instanceof Error ? error.message : error}`);
  }

  critical(message, error) {
    this.log(4, error === undefined ? message : `${message} - ${error instanceof Error ? error.message : error}`);
  }

  setLogIsOn(value) {
    this.logIsOn = value;
  }

  reportFailure(error) {
    if (Date.now() - this.lastWarning < 60000) return;
    this.lastWarning = Date.now();
    console.warn('BMS-Protokoll konnte nicht geschrieben oder bereinigt werden.', error.message);
  }

  async cleanUpLogs() {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - logExpirationDays + 1);
    if (!Number.isFinite(cutoff.getTime())) return;
    const directory = path.dirname(logFilePath);
    const prefix = path.basename(logFilePath) + '.';
    try {
      const entries = await fs.promises.readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.startsWith(prefix)) continue;
        const match = /^(\d{4}-\d{2}-\d{2})\.log$/.exec(entry.name.slice(prefix.length));
        if (!match || match[1] >= localDay(cutoff)) continue;
        try {
          await fs.promises.unlink(path.join(directory, entry.name));
        } catch (error) {
          if (error.code !== 'ENOENT') this.reportFailure(error);
        }
      }
    } catch (error) {
      this.reportFailure(error);
    }
  }
}

module.exports = new Logger();
