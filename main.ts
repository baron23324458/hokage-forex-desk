// Sandbox entrypoint for predicted-forex-week-01.
// The grading sandbox has no network and no secrets; it only needs the
// bind-by-receipt file copied to /output/PREDICTED.json, byte for byte.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('/output', { recursive: true });
copyFileSync('/bot/PREDICTED.json', '/output/PREDICTED.json');
console.log('PREDICTED.json copied to /output/PREDICTED.json');
