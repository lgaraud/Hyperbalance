# tradeLudo

Weekly rebalance bot for Hyperliquid spot balances. It targets a 50/50 split by value between USDC and HYPE.

## How it works

- Reads spot balances for USDC and HYPE.
- Reads the HYPE mid/mark price from spot asset contexts.
- Places an IOC limit order to move the portfolio to 50/50 by value.

## Setup

1) Create GitHub Actions secrets:
- `HYPERLIQUID_PRIVATE_KEY` (required)
- `HYPERLIQUID_ADDRESS` (optional, defaults to the private key address)

2) (Optional) Create GitHub Actions variables:
- `HYPERLIQUID_IS_TESTNET` ("true" or "false")
- `HYPERLIQUID_API_URL` (override API URL)
- `HYPE_SYMBOL` (default "HYPE")
- `USDC_SYMBOL` (default "USDC")
- `MIN_TRADE_USDC` (default "1")
- `SLIPPAGE_BPS` (default "50")
- `PRICE_DECIMALS` (default "6")
- `DRY_RUN` ("true" to log without trading)

## Local run

```sh
npm install
npm run rebalance
```

## Notes

- The bot uses the spot trading universe that includes HYPE and USDC and places an IOC limit order.
- If your account uses a sub-account or different pair name, set `HYPERLIQUID_ADDRESS` or the symbols accordingly.
