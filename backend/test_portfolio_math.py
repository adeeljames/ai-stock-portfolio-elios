import unittest

from backend.portfolio_math import (
    compute_portfolio_metrics,
    is_valid_ticker_symbol,
    make_deterministic_id,
    normalize_ticker,
)


class TestPortfolioMath(unittest.TestCase):
    def setUp(self) -> None:
        self.accounts = [
            {
                "id": "acc-1",
                "ownerId": "u1",
                "name": "Individual Brokerage",
                "type": "taxable",
                "institution": "Fidelity",
                "currency": "USD",
                "notes": "",
            },
            {
                "id": "acc-2",
                "ownerId": "u1",
                "name": "Roth IRA",
                "type": "roth_ira",
                "institution": "Vanguard",
                "currency": "USD",
                "notes": "",
            },
        ]
        self.holdings = [
            {
                "id": "lot-1",
                "ownerId": "u1",
                "accountId": "acc-1",
                "ticker": "GOOGL",
                "companyName": "Alphabet Inc.",
                "quantity": 10,
                "purchasePrice": 100,
                "purchaseDate": "2024-01-10",
                "fees": 5,
                "notes": "",
                "idempotencyKey": "k1",
            },
            {
                "id": "lot-2",
                "ownerId": "u1",
                "accountId": "acc-2",
                "ticker": "googl",
                "companyName": "Alphabet Inc.",
                "quantity": 10,
                "purchasePrice": 150,
                "purchaseDate": "2024-06-10",
                "fees": 0,
                "notes": "",
                "idempotencyKey": "k2",
            },
            {
                "id": "lot-3",
                "ownerId": "u1",
                "accountId": "acc-1",
                "ticker": "AAPL",
                "companyName": "Apple Inc.",
                "quantity": 5,
                "purchasePrice": 200,
                "purchaseDate": "2024-07-01",
                "fees": 0,
                "notes": "",
                "idempotencyKey": "k3",
            },
        ]

    def test_combined_positions_and_fees(self) -> None:
        quotes = {
            "GOOGL": {"ticker": "GOOGL", "companyName": "Alphabet Inc.", "price": 180, "change": 2, "status": "fresh", "asOf": "2026-12-21T20:00:00Z"},
            "AAPL": {"ticker": "AAPL", "companyName": "Apple Inc.", "price": 220, "change": -1, "status": "fresh", "asOf": "2026-12-21T20:00:00Z"},
        }
        metrics = compute_portfolio_metrics(self.accounts, self.holdings, quotes)
        self.assertEqual(metrics["totalCostBasis"], 3505.0)
        self.assertEqual(metrics["totalMarketValue"], 4700.0)
        self.assertEqual(metrics["totalUnrealizedGainLoss"], 1195.0)
        self.assertEqual(metrics["totalUnrealizedGainLossPct"], 34.09)
        googl = next(p for p in metrics["combinedPositions"] if p["ticker"] == "GOOGL")
        self.assertEqual(googl["totalQuantity"], 20.0)
        self.assertEqual(googl["weightedAvgCost"], 125.25)
        self.assertEqual(googl["concentrationFlag"], "high")

    def test_missing_and_stale_quotes(self) -> None:
        quotes = {
            "GOOGL": {"ticker": "GOOGL", "companyName": "Alphabet Inc.", "price": 180, "change": 0, "status": "stale", "asOf": "2026-12-21T19:00:00Z"},
        }
        metrics = compute_portfolio_metrics(self.accounts, self.holdings, quotes)
        self.assertTrue(metrics["hasStaleQuotes"])
        self.assertTrue(metrics["hasMissingQuotes"])
        self.assertEqual(metrics["missingTickers"], ["AAPL"])
        self.assertEqual(metrics["pricedCostBasis"], 2505.0)
        self.assertEqual(metrics["totalMarketValue"], 3600.0)

    def test_empty_portfolio(self) -> None:
        metrics = compute_portfolio_metrics([], [], {})
        self.assertEqual(metrics["totalMarketValue"], 0.0)
        self.assertEqual(metrics["totalUnrealizedGainLossPct"], 0.0)

    def test_ticker_and_idempotency(self) -> None:
        self.assertEqual(normalize_ticker("  brk.b "), "BRK.B")
        self.assertTrue(is_valid_ticker_symbol("BRK.B"))
        self.assertFalse(is_valid_ticker_symbol("AAPL; DROP"))
        self.assertEqual(
            make_deterministic_id("lot", "acc-1-GOOGL-2024"),
            make_deterministic_id("lot", "acc-1-GOOGL-2024"),
        )


if __name__ == "__main__":
    unittest.main()
