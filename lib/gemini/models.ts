/** Free-tier Gemini models available through the API (no billing required).
 *  Sources: aifreeapi.com, laozhang.ai, costgoat.com, felloai.com (Nov 2026). */
export const GEMINI_MODELS = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', note: 'Mới nhất (11/2026), nhanh hơn 3.8 Flash, có free tier' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: 'Flash thông minh nhất, đề xuất cho hầu hết tác vụ' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', note: 'Flash ổn định, miễn phí' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', note: 'Nhẹ, nhanh, free tier cao nhất' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', note: 'Flash-Lite cũ hơn, miễn phí' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', note: 'Flash tiêu chuẩn, miễn phí (mặc định)' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', note: 'Free tier cao nhất (15 RPM, 1000 RPD)' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', note: 'Pro, free tier rất hạn chế (5 RPM, 100 RPD)' },
] as const;
