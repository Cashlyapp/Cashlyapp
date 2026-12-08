import { toMonthKey } from '../core-utils.js';

export const APP_VERSION = 'v1.8.0';

export const state = {
  month: toMonthKey(new Date()),
  txs: [],
  accounts: [],
  chartHistory: null,
  statsCategoryChart: null,
  statsHistoryChart: null,
  wealthPageChart: null
};

window.__state = state;
