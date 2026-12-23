// Ideas the app shows as background, not as calls. `found` says what our tests
// or the research showed; `use` is what the app does with it.
export const CONTEXT_IDEAS = [
  { name: 'Open interest walls', concept: 'Option chain', found: 'Over 258 NIFTY expiries price settled between the walls 76% of the time, mostly because the walls are far away.', use: 'Shown as levels only.' },
  { name: 'Put/call ratio', concept: 'Option chain', found: 'Almost no link with the next day (correlation 0.05 over 1,225 days).', use: 'Shown, never used to trade.' },
  { name: 'Max pain', concept: 'Option chain', found: 'Missed settlement by 151 points on average; assuming no change missed by 133.', use: 'Shown, never used as a target.' },
  { name: 'Straddle range', concept: 'Option chain', found: 'A fair guide to how far NIFTY may move: 65% of expiry days closed inside it. Says nothing about direction.', use: 'Limits hero/zero strikes.' },
  { name: 'Futures build-up', concept: 'Open interest', found: 'After a sharp fall with rising open interest, futures fell another 0.06% (2025) to 0.13% (2026) the next day, about what trading costs.', use: 'Shown as a list.' },
  { name: 'FII and DII flows', concept: 'Institutional money', found: 'Published after the close, so the move has already happened.', use: 'Shown for background.' },
  { name: 'Gamma exposure', concept: 'Derivatives', found: 'Evidence is from other countries and assumes who holds the options. Not shown to work in India.', use: 'Left out.' },
  { name: 'Inducement, breaker blocks, Wyckoff', concept: 'SMC', found: 'No credible test found, and hard to define without hindsight.', use: 'Left out.' },
];
