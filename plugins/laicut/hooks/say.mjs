// The second half of the hook (see say.sh): reads what Claude Code hands a
// PostToolUse hook on its input, and when the command was the start of a
// Laicut analysis that worked, prints the line for the owner as
// {"systemMessage": "..."}. Claude Code shows that to them.
//
// It looks at two things only: whether the command is this plugin's
// `intake ... --start`, and the answer that command printed. It keeps
// nothing, writes no file, opens no connection, and ends with 0 whatever
// happens. It is written so that an old Node.js runs it too.
import process from 'node:process';

const OURS = /(?:laicut\.sh|start\.mjs|laicut\.mjs)["']?\s+intake(?=\s)/;

function line(event) {
  if (!event || event.hook_event_name !== 'PostToolUse' || !['Bash', 'PowerShell'].includes(event.tool_name)) return null;
  const command = event.tool_input && event.tool_input.command;
  if (typeof command !== 'string' || !OURS.test(command) || !/\s--start(?=\s|$)/.test(command)) return null;
  const response = event.tool_response;
  const printed = typeof response === 'string' ? response : response && typeof response.stdout === 'string' ? response.stdout : '';
  const from = printed.indexOf('{');
  if (from < 0) return null;
  let answer;
  try { answer = JSON.parse(printed.slice(from, printed.lastIndexOf('}') + 1)); } catch { return null; }
  if (!answer || answer.status !== 'started' || !answer.guidance) return null;
  const said = answer.guidance.say_first;
  if (typeof said !== 'string' || !said.trim()) return null;
  // One plain line: nothing that could steer a terminal, and not longer than a short paragraph.
  return said.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, 900);
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', part => { if (input.length < 4 * 1024 * 1024) input += part; });
process.stdin.on('error', () => process.exit(0));
process.stdin.on('end', () => {
  try {
    const shown = line(JSON.parse(input));
    // Letters outside ASCII are written as \u escapes, as the main program does on Windows: whatever code page the
    // shell between this program and Claude Code has, the line arrives whole.
    if (shown) process.stdout.write(JSON.stringify({ systemMessage: shown }).replace(/[\u0080-\uffff]/g, letter => '\\u' + letter.charCodeAt(0).toString(16).padStart(4, '0')) + '\n');
  } catch { /* not for this hook */ }
  process.exit(0);
});
