#!/usr/bin/env node
// Plain JavaScript, so that an old Node can still read it and say what is wrong.
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`agents needs Node 24 or newer, and this is ${process.versions.node}.`);
  process.exit(1);
}
await import('../server/src/main.ts');
