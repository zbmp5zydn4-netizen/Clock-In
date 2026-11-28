#!/usr/bin/env node
/*
 * Packt die Zeiterfassung in eine einzelne Datei:
 *   dist/zeiterfassung.html            per Doppelklick nutzbar (ohne Standort, der braucht https)
 *   dist/zeiterfassung-artifact.html   ohne Seitengerüst, zum Veröffentlichen als Claude-Artifact
 *
 *   node build.mjs
 *
 * Die Ein-Datei-Fassungen laufen ohne Konto: Supabase-Anbindung bleibt draußen.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(DIR, 'dist');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const html = read('index.html');

const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
const fonts = html.match(/<link rel="stylesheet" href="https:\/\/fonts[^>]+>/)[0];
const scripts = [...body.matchAll(/<script src="([^"?]+)(?:\?[^"]*)?"><\/script>/g)].map((m) => m[1]).filter((f) => !/^(config\.js|vendor\/|js\/remote\.js)/.test(f)).map((f) => read(f).replace(/<\/script/gi, '<\\/script'));
const markup = body.replace(/<script src="[^"]+"><\/script>\s*/g, '').trim();
const css = read('app.css').replace(/<\/style/gi, '<\\/style');

const inner = `<title>Zeiterfassung</title>
<meta name="claude:viewport-fit-sides" content="cover">
${fonts}
<style>
${css}</style>
${markup}
${scripts.map((s) => `<script>\n${s}</script>`).join('\n')}
`;

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'zeiterfassung-artifact.html'), inner);
fs.writeFileSync(
  path.join(OUT, 'zeiterfassung.html'),
  `<!DOCTYPE html>\n<html lang="de">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n</head>\n<body>\n${inner}</body>\n</html>\n`
);
console.log('dist/zeiterfassung.html und dist/zeiterfassung-artifact.html geschrieben');
