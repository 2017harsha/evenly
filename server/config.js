// Every setting comes from environment variables. See .env.example for the list.

const clean = (v) => (v && v.trim() ? v.trim() : undefined);

export function loadConfig(env = process.env) {
  const get = (k) => clean(env[k]);
  const production = env.NODE_ENV === 'production';
  const need = (k, why) => {
    const v = get(k);
    if (!v && production) throw new Error(`${k} is not set. ${why}`);
    return v;
  };

  const provider = (get('AI_PROVIDER') || 'claude').toLowerCase();
  const providers = {
    claude: { key: get('ANTHROPIC_API_KEY'), model: get('CLAUDE_MODEL') || 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com' },
    gemini: { key: get('GEMINI_API_KEY'), model: get('GEMINI_MODEL'), baseUrl: 'https://generativelanguage.googleapis.com' },
    openai: { key: get('OPENAI_API_KEY'), model: get('OPENAI_MODEL'), baseUrl: 'https://api.openai.com' },
    groq: { key: get('GROQ_API_KEY'), model: get('GROQ_MODEL') || 'qwen/qwen3.8-27b', baseUrl: 'https://api.groq.com/openai' },
  };
  if (!providers[provider]) throw new Error(`AI_PROVIDER must be claude, gemini, openai or groq, not "${provider}".`);
  const chosen = providers[provider];

  const wa = { token: get('WHATSAPP_TOKEN'), phoneNumberId: get('WHATSAPP_PHONE_NUMBER_ID'), template: get('WHATSAPP_TEMPLATE') };
  const publicUrl = (get('PUBLIC_URL') || get('RENDER_EXTERNAL_URL') || `http://localhost:${get('PORT') || 3000}`).replace(/\/+$/, '');

  return {
    production,
    port: Number(get('PORT') || 3000),
    publicUrl,
    databaseUrl: need('DATABASE_URL', 'Without it, everything people enter would be lost when the host restarts.'),
    secret: need('APP_SECRET', 'It signs private links. Use a long random value.') || 'local-development-only',
    adminKey: get('ADMIN_KEY'),
    excludedPhones: (get('EXCLUDED_PHONES') || '').split(',').map((p) => p.replace(/\D/g, '').slice(-10)).filter(Boolean),
    cronKey: get('CRON_KEY'),
    ai: chosen.key && chosen.model ? { provider, ...chosen } : null,
    scansPerMemberPerDay: Number(get('SCANS_PER_MEMBER_PER_DAY') || 10),
    scansPerDay: Number(get('SCANS_PER_DAY') || 100),
    whatsapp: wa.token && wa.phoneNumberId && wa.template
      ? { ...wa, language: get('WHATSAPP_TEMPLATE_LANGUAGE') || 'en', apiVersion: get('WHATSAPP_API_VERSION') || 'v23.0', baseUrl: 'https://graph.facebook.com' }
      : null,
  };
}
