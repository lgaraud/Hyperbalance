import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";

const REQUIRED_ENV = ["HYPERLIQUID_PRIVATE_KEY"];

function getEnv(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === "") return fallback;
  return value;
}

function requireEnv(name) {
  const value = getEnv(name, null);
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

function roundDown(value, decimals) {
  if (decimals <= 0) return Math.floor(value);
  const factor = 10 ** decimals;
  return Math.floor(value * factor) / factor;
}

function formatDecimal(value, decimals) {
  const fixed = value.toFixed(decimals);
  return fixed.replace(/\.?0+$/, "");
}

async function main() {
  for (const key of REQUIRED_ENV) requireEnv(key);

  const privateKey = requireEnv("HYPERLIQUID_PRIVATE_KEY");
  const wallet = privateKeyToAccount(privateKey);

  const address = getEnv("HYPERLIQUID_ADDRESS", wallet.address);
  const hypeSymbol = getEnv("HYPE_SYMBOL", "HYPE");
  const usdcSymbol = getEnv("USDC_SYMBOL", "USDC");
  const minTradeUsdc = Number(getEnv("MIN_TRADE_USDC", "1"));
  const slippageBps = Number(getEnv("SLIPPAGE_BPS", "50"));
  const priceDecimals = Number(getEnv("PRICE_DECIMALS", "6"));
  const isTestnet = getEnv("HYPERLIQUID_IS_TESTNET", "false") === "true";
  const apiUrl = getEnv("HYPERLIQUID_API_URL", "");
  const dryRun = getEnv("DRY_RUN", "false") === "true";

  const transportOptions = {};
  if (isTestnet) transportOptions.isTestnet = true;
  if (apiUrl) transportOptions.apiUrl = apiUrl;

  const transport = new HttpTransport(transportOptions);
  const info = new InfoClient({ transport });

  const [spotMeta, assetCtxs] = await info.spotMetaAndAssetCtxs();
  const spotState = await info.spotClearinghouseState({ user: address });

  const tokensByName = new Map(spotMeta.tokens.map((token) => [token.name, token]));
  const hypeToken = tokensByName.get(hypeSymbol);
  const usdcToken = tokensByName.get(usdcSymbol);

  if (!hypeToken) {
    throw new Error(`Token not found in spot meta: ${hypeSymbol}`);
  }
  if (!usdcToken) {
    throw new Error(`Token not found in spot meta: ${usdcSymbol}`);
  }

  const possiblePairs = spotMeta.universe.filter((u) =>
    u.tokens.includes(hypeToken.index) && u.tokens.includes(usdcToken.index),
  );
  const tradingPair = possiblePairs.find((u) => u.isCanonical) ?? possiblePairs[0];
  if (!tradingPair) {
    throw new Error(`Spot trading pair not found for ${hypeSymbol}/${usdcSymbol}`);
  }

  const hypeCtx = assetCtxs.find((ctx) => ctx.coin === hypeSymbol);
  if (!hypeCtx) {
    throw new Error(`Spot asset context not found for ${hypeSymbol}`);
  }

  const midPxRaw = hypeCtx.midPx ?? hypeCtx.markPx;
  if (!midPxRaw) {
    throw new Error(`Missing mid/mark price for ${hypeSymbol}`);
  }

  const midPx = Number(midPxRaw);
  if (!Number.isFinite(midPx) || midPx <= 0) {
    throw new Error(`Invalid mid price for ${hypeSymbol}: ${midPxRaw}`);
  }

  const balanceByCoin = new Map(spotState.balances.map((b) => [b.coin, b]));
  const hypeBalance = balanceByCoin.get(hypeSymbol);
  const usdcBalance = balanceByCoin.get(usdcSymbol);

  const hypeAvailable = hypeBalance
    ? Number(hypeBalance.total) - Number(hypeBalance.hold)
    : 0;
  const usdcAvailable = usdcBalance
    ? Number(usdcBalance.total) - Number(usdcBalance.hold)
    : 0;

  const hypeValue = hypeAvailable * midPx;
  const totalValue = usdcAvailable + hypeValue;

  if (totalValue <= 0) {
    console.log("No assets available to rebalance.");
    return;
  }

  const targetValue = totalValue / 2;
  const deltaUsdc = usdcAvailable - targetValue;
  const deltaAbs = Math.abs(deltaUsdc);

  console.log(`USDC available: ${usdcAvailable}`);
  console.log(`${hypeSymbol} available: ${hypeAvailable}`);
  console.log(`${hypeSymbol} price: ${midPx}`);
  console.log(`Target value per asset: ${targetValue}`);

  if (deltaAbs < minTradeUsdc) {
    console.log(`Delta ${deltaAbs} USDC below threshold ${minTradeUsdc}. No trade.`);
    return;
  }

  const isBuy = deltaUsdc > 0;
  const slippageFactor = slippageBps / 10_000;
  const limitPrice = isBuy ? midPx * (1 + slippageFactor) : midPx * (1 - slippageFactor);

  let size = deltaAbs / limitPrice;
  size = roundDown(size, hypeToken.szDecimals);

  if (size <= 0) {
    console.log("Computed size is zero after rounding. No trade.");
    return;
  }

  const notional = size * limitPrice;
  if (notional < minTradeUsdc) {
    console.log(`Trade notional ${notional} below threshold ${minTradeUsdc}. No trade.`);
    return;
  }

  if (isBuy && notional > usdcAvailable) {
    size = roundDown(usdcAvailable / limitPrice, hypeToken.szDecimals);
  }
  if (!isBuy && size > hypeAvailable) {
    size = roundDown(hypeAvailable, hypeToken.szDecimals);
  }

  if (size <= 0) {
    console.log("Adjusted size is zero after balance checks. No trade.");
    return;
  }

  const order = {
    a: tradingPair.index,
    b: isBuy,
    p: formatDecimal(limitPrice, priceDecimals),
    s: formatDecimal(size, hypeToken.szDecimals),
    r: false,
    t: { limit: { tif: "Ioc" } },
  };

  console.log(`Placing ${isBuy ? "BUY" : "SELL"} order:`, order);

  if (dryRun) {
    console.log("DRY_RUN enabled. Skipping order placement.");
    return;
  }

  const exchange = new ExchangeClient({ transport, wallet });
  const result = await exchange.order({
    orders: [order],
    grouping: "na",
  });

  console.log("Order result:");
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
