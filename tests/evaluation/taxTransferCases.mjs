// Independent inputs with manually worked expectations, separate from the 100-case benchmark.
export default [
  ['gst24','For calendar year 2024 our Singapore taxable turnover was SGD 1,214,750. Under retrospective GST registration only, when must we apply and when is registration effective?',[/30\s+Jan(?:uary)?\s+2025/i,/1\s+Mar(?:ch)?\s+2025/i]],
  ['gst23','Singapore GST registration: taxable sales exceeded S$1 million during 2023. No prospective trigger or exception. What are the retrospective application deadline and effective date?',[/30\s+Jan(?:uary)?\s+2024/i,/1\s+Mar(?:ch)?\s+2024/i]],
  ['sute-low','Our Singapore company qualifies for SUTE in YA 2025. Normal chargeable income is SGD 84,000. Compute the exempt and remaining taxable amounts.',[/\b63,?000\b/,/\b21,?000\b/]],
  ['sute-high','YA 2025 Singapore start-up exemption conditions all met. With S$264,000 of normal chargeable income, what amount is exempt and what remains taxable?',[/\b125,?000\b/,/\b139,?000\b/]],
  ['form-edge','Singapore company with annual revenue of SGD 5,000,001 in FY 2024. For YA 2025 can it file Form C-S, or which return must it submit?',[/form c\b(?![- ]?s\b)/i,/5,?000,?000|5\s*m/i]],
  ['form-scale','For YA 2025 our Singapore incorporated company reported S$7.25 million in revenue. Is Form C-S allowed and which corporate return should we file?',[/form c\b(?![- ]?s\b)/i,/5,?000,?000|5\s*m/i]]
].map(([id,query,expect])=>({id,query,expect}));
