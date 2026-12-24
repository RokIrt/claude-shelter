// The Christmas holidays: residents wear Santa hats and a tree stands in the lounge.

/**
 * Is it the holidays, 24 December to 6 January inclusive, on the viewer's own calendar?
 * @param {number} nowMs epoch ms
 */
export function isChristmas(nowMs) {
  if (!Number.isFinite(nowMs)) return false;
  const d = new Date(nowMs), month = d.getMonth(), day = d.getDate();
  return month === 11 ? day >= 24 : month === 0 && day <= 6;
}
