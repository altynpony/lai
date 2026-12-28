#!/usr/bin/env node
// The way in where the shell launcher cannot be used: Windows PowerShell.
//
//   & "$env:USERPROFILE\.laicut\bin\node.exe" "C:\path\to\skills\laicut\scripts\start.mjs" COMMAND [ARGUMENTS]
//
// It checks the Node.js it was started with, then hands over to laicut.mjs.
if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('Laicut: This Node.js is ' + process.version + ', and Laicut needs version 22 or later.');
  console.error('Next: Read "Node.js or FFmpeg is missing" in SKILL.md and do what it says for a missing Node.js.');
  process.exit(1);
}
await import('./laicut.mjs');
