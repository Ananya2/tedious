if (typeof globalThis.Temporal === 'undefined') {
  require('temporal-polyfill/global');
}

require('@babel/register')({
  extensions: ['.js', '.ts'],
  plugins: [ 'istanbul' ]
});
