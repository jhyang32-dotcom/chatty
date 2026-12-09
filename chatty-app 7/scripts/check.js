'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const htmlPath = require('node:path').join(__dirname, '..', 'public', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map(match => match[1].trim()).filter(Boolean);
if (!scripts.length) throw new Error('No inline JavaScript was found in public/index.html');
scripts.forEach((source, index) => new vm.Script(source, { filename: `index-inline-${index + 1}.js` }));
const staticMarkup = html.split('<script')[0];
const ids = [...staticMarkup.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
if (duplicates.length) throw new Error(`Duplicate HTML IDs: ${[...new Set(duplicates)].join(', ')}`);
for (const required of ['composer','messageInput','filePicker','emojiTray','commandSuggestions','featureModal']) {
  if (!ids.includes(required)) throw new Error(`Required UI element is missing: #${required}`);
}
console.log(`Chatty checks passed: ${scripts.length} inline script(s), ${ids.length} unique element IDs.`);
