import getpass
import json
import time
from pathlib import Path

import requests
from openpyxl import load_workbook
from io import BytesIO


BASE_URL = "http://127.0.0.1:8003"


def main():
    print("=" * 60)
    print("GLOBAL EAGLE - REPORTS API TEST")
    print("=" * 60)

    email = input("Admin/Staff email: ").strip()
    password = getpass.getpass("Password: ")

    # Login
    print("\n[1] Login...")
    start = time.perf_counter()

    try:
        response = requests.post(
            f"{BASE_URL}/api/auth/login",
            json={"email": email, "password": password},
            timeout=30,
        )
    except requests.RequestException as exc:
        print(f"LOGIN CONNECTION ERROR: {exc}")
        return

    login_time = time.perf_counter() - start
    print(f"HTTP: {response.status_code}")
    print(f"Time: {login_time:.2f}s")

    if response.status_code != 200:
        print("Login failed. Check credentials and backend status.")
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
    print(f"Login successful. User role: {user.get('role', 'unknown')}")

    headers = {"Authorization": f"Bearer {token}"}
    session = requests.Session()
    session.headers.update(headers)

    results = []

    # 1. Statistics
    print("\n[2] Testing Statistics...")
    start = time.perf_counter()

    try:
        response = session.get(
            f"{BASE_URL}/api/reports/statistics",
            timeout=60,
        )
        elapsed = time.perf_counter() - start

        passed = response.status_code == 200
        data = response.json() if passed else {}

        if passed:
            print("HTTP:", response.status_code)
            print(f"Time: {elapsed:.2f}s")
            print("Total Applications:", data.get("totalApplications"))
            print("Verified:", data.get("verified"))
            print("Pending:", data.get("pending"))
            print("Applications returned:", len(data.get("applications", [])))
        else:
            print("FAILED:", response.status_code, response.text[:500])

        results.append(("Statistics", passed, elapsed))

    except (requests.RequestException, ValueError) as exc:
        print("ERROR:", exc)
        results.append(("Statistics", False, 0))

    # 2. CSV Export
    print("\n[3] Testing CSV Export...")
    start = time.perf_counter()

    try:
        response = session.get(
            f"{BASE_URL}/api/reports/export/csv",
            timeout=60,
        )
        elapsed = time.perf_counter() - start

        content = response.content
        passed = (
            response.status_code == 200
            and "text/csv" in response.headers.get("Content-Type", "")
            and b"applicationNumber" in content
        )

        if passed:
            Path("benchmark_reports_export.csv").write_bytes(content)
            print("HTTP:", response.status_code)
            print(f"Time: {elapsed:.2f}s")
            print("CSV size:", len(content), "bytes")
            print("Saved: benchmark_reports_export.csv")
        else:
            print("FAILED:", response.status_code, response.text[:500])

        results.append(("CSV Export", passed, elapsed))

    except requests.RequestException as exc:
        print("ERROR:", exc)
        results.append(("CSV Export", False, 0))

    # 3. Excel Export
    print("\n[4] Testing Excel Export...")
    start = time.perf_counter()

    try:
        response = session.get(
            f"{BASE_URL}/api/reports/export/excel",
            timeout=60,
        )
        elapsed = time.perf_counter() - start

        content = response.content
        passed = response.status_code == 200

        if passed:
            try:
                workbook = load_workbook(
                    BytesIO(content),
                    read_only=True,
                    data_only=True,
                )
                sheet = workbook["Applications"]
                row_count = max(sheet.max_row - 1, 0)
                headers_found = [
                    cell.value for cell in next(sheet.iter_rows(max_row=1))
                ]
                workbook.close()

                passed = (
                    "applicationNumber" in headers_found
                    and row_count >= 0
                )
            except Exception as exc:
                print("Invalid XLSX:", exc)
                passed = False
                row_count = 0

        if passed:
            Path("benchmark_reports_export.xlsx").write_bytes(content)
            print("HTTP:", response.status_code)
            print(f"Time: {elapsed:.2f}s")
            print("Excel rows:", row_count)
            print("Excel size:", len(content), "bytes")
            print("Saved: benchmark_reports_export.xlsx")
        else:
            print("FAILED:", response.status_code)

        results.append(("Excel Export", passed, elapsed))

    except requests.RequestException as exc:
        print("ERROR:", exc)
        results.append(("Excel Export", False, 0))

    # Summary
    print("\n" + "=" * 60)
    print("TEST SUMMARY")
    print("=" * 60)

    for name, passed, elapsed in results:
        status = "PASS" if passed else "FAIL"
        print(f"{name:<15} {status:<8} {elapsed:.2f}s")

    print("-" * 60)
    print(f"Passed: {sum(item[1] for item in results)}/3")
    print(f"Failed: {sum(not item[1] for item in results)}/3")
    print("=" * 60)

    session.close()


if __name__ == "__main__":
    main()
