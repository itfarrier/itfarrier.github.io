module.exports = {
  '*.{js,mjs,cjs,json,json5,css,scss,less,md,mdx,yml,yaml,sh}': ['prettier --log-level debug --write'],
  '*.{js,mjs,cjs,json,json5}': ['eslint --debug --fix'],
};
