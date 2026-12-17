import getpass
import statistics
import time

import requests


BASE_URL = "http://127.0.0.1:8003"
LOGIN_TIMEOUT = 30
DASHBOARD_TIMEOUT = 180
RUNS = 5


def main():
    print("=" * 65)
    print("GLOBAL EAGLE - DASHBOARD API BENCHMARK")
    print("=" * 65)

    email = input("Admin/Staff email: ").strip()
    password = getpass.getpass("Password: ")

    # Login
    print("\n[1] Login...")
    start = time.perf_counter()

    try:
        response = requests.post(
            f"{BASE_URL}/api/auth/login",
            json={"email": email, "password": password},
            timeout=LOGIN_TIMEOUT,
        )
    except requests.RequestException as exc:
        print(f"LOGIN CONNECTION ERROR: {exc}")
        return

    print(f"HTTP: {response.status_code}")
    print(f"Time: {time.perf_counter() - start:.2f}s")

    if response.status_code != 200:
        print("Login failed:", response.text[:500])
        return

    try:
        payload = response.json()
    except ValueError:
        print("Login response is not valid JSON.")
        return

    token = payload.get("access_token") or payload.get("token")
    if not token:
        print("No access token returned.")
        return

    user = payload.get("user") or {}
    print(f"Login successful. Role: {user.get('role', 'unknown')}")

    session = requests.Session()
    session.headers.update({
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
    })

    url = f"{BASE_URL}/api/dashboard"

    # Warm-up request (not included in average)
    print("\n[2] Warm-up request...")
    start = time.perf_counter()

    try:
        response = session.get(url, timeout=DASHBOARD_TIMEOUT)
        warmup_time = time.perf_counter() - start
    except requests.RequestException as exc:
        print(f"WARM-UP ERROR: {exc}")
        return

    print(f"HTTP: {response.status_code}")
    print(f"Time: {warmup_time:.2f}s")

    if response.status_code != 200:
        print("Dashboard request failed:")
        print(response.text[:1000])
        return

    try:
        data = response.json()
    except ValueError:
        print("Dashboard response is not valid JSON.")
        return

    print("Response size:", len(response.content), "bytes")
    print("Top-level keys:", list(data.keys()))
    print(
        "Recent applications:",
        len(data.get("recentApplications") or []),
    )

    # Benchmark
    print(f"\n[3] Benchmarking {RUNS} requests...")
    results = []
    failures = 0

    for index in range(1, RUNS + 1):
        start = time.perf_counter()

        try:
            response = session.get(url, timeout=DASHBOARD_TIMEOUT)
            elapsed = time.perf_counter() - start

            if response.status_code == 200:
                try:
                    response.json()
                    results.append(elapsed)
                    print(
                        f"Run {index}: HTTP {response.status_code} "
                        f"| {elapsed:.2f}s "
                        f"| {len(response.content):,} bytes"
                    )
                except ValueError:
                    failures += 1
                    print(f"Run {index}: Invalid JSON")
            else:
                failures += 1
                print(
                    f"Run {index}: HTTP {response.status_code} "
                    f"| {elapsed:.2f}s"
                )
                print(response.text[:300])

        except requests.RequestException as exc:
            failures += 1
            print(f"Run {index}: ERROR: {exc}")

    session.close()

    # Summary
    print("\n" + "=" * 65)
    print("DASHBOARD BENCHMARK SUMMARY")
    print("=" * 65)

    print("Successful runs:", len(results))
    print("Failed runs:", failures)

    if results:
        print(f"Average:  {statistics.mean(results):.2f}s")
        print(f"Fastest:  {min(results):.2f}s")
        print(f"Slowest:  {max(results):.2f}s")
        print(f"Median:   {statistics.median(results):.2f}s")

    print("=" * 65)


if __name__ == "__main__":
    main()
