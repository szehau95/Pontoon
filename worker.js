// Runs the solver off the main thread so taps stay instant on a phone.
import { analyze, roundEV, strategyChart } from './src/engine.js';

self.onmessage = ({ data: { id, kind, args } }) => {
  try {
    const result =
      kind === 'analyze' ? analyze(args) : kind === 'edge' ? roundEV(args.shoe, args.rules) : strategyChart(args.rules);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
