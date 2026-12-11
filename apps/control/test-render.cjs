/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS test helper */
// Lets plain `node --test` load .ts/.tsx Control sources (including the "@/"
// path alias from tsconfig.json) and render them to static HTML.
const { readFileSync } = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('typescript');

const root = __dirname;
const resolve = Module._resolveFilename;
Module._resolveFilename = function resolveAlias(request, ...rest) {
  return resolve.call(this, request.startsWith('@/') ? path.join(root, request.slice(2)) : request, ...rest);
};
require.extensions['.tsx'] = (module, file) => module._compile(ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText, file);
require.extensions['.ts'] = require.extensions['.tsx'];
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

module.exports = { h: React.createElement, render: renderToStaticMarkup };
