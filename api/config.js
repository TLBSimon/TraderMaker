module.exports = function handler(req, res) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;

  res.setHeader("Cache-Control", "no-store");

  if (!url || !key) {
    res.status(500).json({
      error: "Chýba SUPABASE_URL alebo SUPABASE_PUBLISHABLE_KEY vo Vercel Environment Variables."
    });
    return;
  }

  res.status(200).json({
    SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: key
  });
};
