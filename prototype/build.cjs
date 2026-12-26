const fs = require("fs");
const js = require("esbuild").buildSync({
  entryPoints: ["studio.jsx"],
  bundle: true,
  write: false,
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
}).outputFiles[0].text;
fs.writeFileSync(
  "index.html",
  '<!doctype html><html lang="zh-CN"><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>Compose Studio · 交互原型</title><style>' +
    fs.readFileSync("style.css", "utf8") +
    '</style><div id="root"></div><script>' +
    js.replace(/<\/script/gi, "<\\/script") +
    "</script></html>",
);
