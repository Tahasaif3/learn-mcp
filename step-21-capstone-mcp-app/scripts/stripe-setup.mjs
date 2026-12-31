// Makes the two Stripe TEST-mode products (Stockroom Pro, $29 a month, and Stockroom Team, $99 a month) and prints their price ids.
// Run it in YOUR OWN terminal, so the key stays with you and never goes into a chat or a file:
//
//   PowerShell:  $env:STRIPE_SECRET_KEY = Read-Host "Stripe test secret key"; node scripts/stripe-setup.mjs
//   bash:        read -s -p "Stripe test secret key: " STRIPE_SECRET_KEY; export STRIPE_SECRET_KEY; node scripts/stripe-setup.mjs
//
// It refuses any key that does not start with sk_test_, prints only price ids (they are not secret), and never prints the key.
// Running it twice makes two sets of products: Stripe has no "find or create" for products. Use the ids from the run you keep.
const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!key.startsWith("sk_test_")) {
  console.error("Set STRIPE_SECRET_KEY to a Stripe TEST-mode secret key (it starts with sk_test_). Live keys are refused.");
  process.exit(1);
}

async function stripe(path, fields) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Stripe said ${res.status}: ${body?.error?.message ?? "no message"}`);
  return body;
}

const plans = [
  { env: "STRIPE_PRICE_PRO", name: "Stockroom Pro (test)", cents: 2900 },
  { env: "STRIPE_PRICE_TEAM", name: "Stockroom Team (test)", cents: 9900 },
];
for (const plan of plans) {
  const product = await stripe("products", { name: plan.name });
  const price = await stripe("prices", { product: product.id, unit_amount: String(plan.cents), currency: "usd", "recurring[interval]": "month" });
  console.log(`${plan.env}=${price.id}`);
}
console.log("\nPut these two ids in wrangler.jsonc under vars. They are not secret.");
