(function (scope) {
  'use strict';
  const milliseconds = (delay, speed) => delay * speed;
  if (typeof module === 'object' && module.exports) module.exports = milliseconds;
  else scope.practiceMilliseconds = delay => milliseconds(delay, Number(scope.PRACTICE_SPEED || 1));
})(globalThis);
