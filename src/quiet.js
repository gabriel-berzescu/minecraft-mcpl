// stdout carries the protocol. This module is imported first, so anything a
// library prints while loading, or later, goes to stderr instead.
console.log = console.error;
console.info = console.error;
console.warn = console.error;
console.debug = () => {};
