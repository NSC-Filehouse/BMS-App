'use strict';

const { createHttpError } = require('./utils');

// Multer limits individual files. Count the bytes across all files of a request
// as they arrive, including multipart uploads without a Content-Length header.
function attachmentStorage(maxBytes, message) {
  const totals = new WeakMap();
  return {
    _handleFile(req, file, done) {
      const chunks = [];
      let size = 0;
      let failed = false;
      file.stream.on('data', chunk => {
        if (failed) return;
        const total = (totals.get(req) || 0) + chunk.length;
        totals.set(req, total);
        if (total > maxBytes) {
          failed = true;
          chunks.length = 0;
          done(createHttpError(413, message, { code: 'ATTACHMENT_BATCH_TOO_LARGE' }));
          return;
        }
        chunks.push(chunk);
        size += chunk.length;
      });
      file.stream.once('end', () => {
        if (!failed) done(null, { buffer: Buffer.concat(chunks, size), size });
        chunks.length = 0;
      });
    },
    _removeFile(req, file, done) {
      // On abort Multer also holds shallow copies in the array of placeholders.
      if (Array.isArray(req.files)) req.files.length = 0;
      delete file.buffer;
      done(null);
    },
  };
}

module.exports = { attachmentStorage };
