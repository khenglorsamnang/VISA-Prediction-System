
import asyncio
import statistics
import time

from app.database.mongodb import create_mongo_client
from app.core.config import settings
from app.api.reports import _report_rows


async def main():
    client = create_mongo_client()

    try:
        database = client.get_database(settings.mongodb_database)

        async def run_report():
            return await _report_rows(
                database,
                start_date=None,
                end_date=None,
            )

        print("=" * 60)
        print("VERIFICATION REPORTS PERFORMANCE BENCHMARK")
        print("=" * 60)

        print("\nWarm-up...")
        rows = await run_report()
        print(f"Rows returned: {len(rows)}")

        durations = []

        for i in range(1, 6):
            start = time.perf_counter()
            rows = await run_report()
            elapsed = time.perf_counter() - start

            durations.append(elapsed)

            print(
                f"Run {i}: {elapsed:.2f} seconds | "
                f"Rows: {len(rows)}"
            )

        print("\n" + "=" * 60)
        print(f"Average: {statistics.mean(durations):.2f} seconds")
        print(f"Fastest: {min(durations):.2f} seconds")
        print(f"Slowest: {max(durations):.2f} seconds")
        print("=" * 60)

        if rows:
            first = rows[0]

            print("\nSample report fields:")
            for key in (
                "applicationNumber",
                "verificationStatus",
                "completenessScore",
                "documentCount",
                "missingRequiredDocuments",
                "reportDate",
            ):
                if key in first:
                    print(f"{key}: {first[key]}")

    finally:
        await client.close()


if __name__ == "__main__":
    asyncio.run(main())
