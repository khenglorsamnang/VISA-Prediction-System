import pytest

from mrz_parser import calculate_check_digit, parse_mrz


def _td3_sample():
    line1 = "P<KHMKONG<<RATHA".ljust(44, "<")
    number = "N02619339"
    birth = "860513"
    expiry = "340429"
    optional = "N0002996823<<<"
    line2 = (
        number
        + calculate_check_digit(number)
        + "KHM"
        + birth
        + calculate_check_digit(birth)
        + "F"
        + expiry
        + calculate_check_digit(expiry)
        + optional
        + calculate_check_digit(optional)
    )
    composite = (
        number
        + calculate_check_digit(number)
        + birth
        + calculate_check_digit(birth)
        + expiry
        + calculate_check_digit(expiry)
        + optional
        + calculate_check_digit(optional)
    )
    # The TD3 composite check digit is the final character.
    line2 = line2[:43] + calculate_check_digit(composite)
    return line1, line2


def _td3_passport(
    surname: str,
    given_names: str,
    passport_number: str,
    nationality: str,
    birth_date: str,
    sex: str,
    expiry_date: str,
    issuing_country: str,
):
    line1 = f"P<{issuing_country}{surname}<<{given_names}".ljust(44, "<")
    optional = "A1234567890123"
    line2 = (
        passport_number
        + calculate_check_digit(passport_number)
        + nationality
        + birth_date
        + calculate_check_digit(birth_date)
        + sex
        + expiry_date
        + calculate_check_digit(expiry_date)
        + optional
        + calculate_check_digit(optional)
    )
    composite = (
        line2[:10]
        + line2[13:20]
        + line2[21:43]
    )
    return line1, line2[:43] + calculate_check_digit(composite)


def test_td3_parser_extracts_passport_fields_and_validates_check_digits():
    line1, line2 = _td3_sample()
    result = parse_mrz(f"{line1}\n{line2}")

    assert result["format"] == "TD3"
    assert result["status"] == "VALID"
    assert result["data"]["passport_number"] == "N02619339"
    assert result["data"]["nationality"] == "KHM"
    assert result["data"]["surname"] == "KONG"
    assert result["data"]["given_names"] == "RATHA"
    assert result["data"]["full_name"] == "KONG RATHA"
    assert result["data"]["sex"] == "F"
    assert result["data"]["date_of_birth"] == "1986-05-13"
    assert result["data"]["expiry_date"] == "2034-04-29"
    assert all(result["data"]["check_digits"].values())


@pytest.mark.parametrize(
    (
        "surname",
        "given_names",
        "passport_number",
        "nationality",
        "birth_date",
        "sex",
        "expiry_date",
        "issuing_country",
        "expected_birth",
        "expected_expiry",
    ),
    [
        (
            "DOE",
            "JANE<ALICE",
            "A12345678",
            "USA",
            "900101",
            "F",
            "300630",
            "USA",
            "1990-01-01",
            "2030-06-30",
        ),
        (
            "SMITH",
            "ROBERT<JAMES",
            "B98765432",
            "GBR",
            "821231",
            "M",
            "290228",
            "GBR",
            "1982-12-31",
            "2029-02-28",
        ),
    ],
)
def test_td3_extraction_is_independent_of_passport_holder_and_country(
    surname,
    given_names,
    passport_number,
    nationality,
    birth_date,
    sex,
    expiry_date,
    issuing_country,
    expected_birth,
    expected_expiry,
):
    from app.main import extract_fields

    line1, line2 = _td3_passport(
        surname,
        given_names,
        passport_number,
        nationality,
        birth_date,
        sex,
        expiry_date,
        issuing_country,
    )

    fields = extract_fields(f"{line1}\n{line2}", "passport")

    assert fields["passportNumber"] == passport_number
    assert fields["surname"] == surname
    assert fields["givenNames"] == given_names.replace("<", " ")
    assert fields["fullName"] == f"{surname} {given_names.replace('<', ' ')}"
    assert fields["dateOfBirth"] == expected_birth
    assert fields["expiryDate"] == expected_expiry
    assert fields["nationality"] == nationality
    assert fields["issuingCountry"] == issuing_country
    assert fields["sex"] == sex


def test_passport_visible_fields_extract_issue_date_authority_and_sex():
    from app.main import fallback_extract_fields

    fields = fallback_extract_fields(
        "PASSPORT\n"
        "Passport Number: X12345678\n"
        "Surname: Nguyen\n"
        "Given Names: Minh Anh\n"
        "Date of Birth: 21/07/1994\n"
        "Sex: F\n"
        "Nationality: Vietnamese\n"
        "Country of Issue: Vietnam\n"
        "Date of Issue: 1 March 2020\n"
        "Date of Expiry: 28 February 2030\n"
        "Issuing Authority: Immigration Department",
        "passport",
    )

    assert fields["passportNumber"] == "X12345678"
    assert fields["fullName"] == "Nguyen Minh Anh"
    assert fields["surname"] == "Nguyen"
    assert fields["givenNames"] == "Minh Anh"
    assert fields["dateOfBirth"] == "1994-07-21"
    assert fields["sex"] == "F"
    assert fields["nationality"] == "Vietnamese"
    assert fields["issuingCountry"] == "Vietnam"
    assert fields["issueDate"] == "2020-03-01"
    assert fields["expiryDate"] == "2030-02-28"
    assert fields["issuingAuthority"] == "Immigration Department"


def test_passport_visible_fields_support_labels_on_separate_lines_and_table_cells():
    from app.main import fallback_extract_fields

    fields = fallback_extract_fields(
        "Passport No.\nQ12345678\n"
        "Surname | García\n"
        "Given Names | María José\n"
        "DOB\n14 Feb 1988\n"
        "Sex | Female\n"
        "Nationality\nSpanish\n"
        "Issuing Country | Spain\n"
        "Issued On\n12 Jan 2021\n"
        "Valid Until\n11 Jan 2031\n"
        "Authority of Issue\nMinistry of Foreign Affairs",
        "passport",
    )

    assert fields["passportNumber"] == "Q12345678"
    assert fields["fullName"] == "García María José"
    assert fields["dateOfBirth"] == "1988-02-14"
    assert fields["sex"] == "F"
    assert fields["nationality"] == "Spanish"
    assert fields["issuingCountry"] == "Spain"
    assert fields["issueDate"] == "2021-01-12"
    assert fields["expiryDate"] == "2031-01-11"
    assert fields["issuingAuthority"] == "Ministry of Foreign Affairs"


def test_td3_parser_extracts_individually_verified_fields_when_composite_digit_is_missing():
    line1, line2 = _td3_sample()
    truncated_line2 = line2[:-1]

    result = parse_mrz(f"{line1}\n{truncated_line2}")

    assert result["format"] == "TD3"
    assert result["status"] == "NEEDS_MANUAL_REVIEW"
    assert result["mrz_lines"] == [line1, truncated_line2]
    assert result["data"]["passport_number"] == "N02619339"
    assert result["data"]["nationality"] == "KHM"
    assert result["data"]["full_name"] == "KONG RATHA"
    assert result["data"]["date_of_birth"] == "1986-05-13"
    assert result["data"]["expiry_date"] == "2034-04-29"
    assert result["data"]["check_digits"]["passport_number"] is True
    assert result["data"]["check_digits"]["date_of_birth"] is True
    assert result["data"]["check_digits"]["expiry_date"] is True
    assert result["data"]["check_digits"]["composite"] is None
    assert result["valid_check_digits"] == 3
    assert result["total_check_digits"] == 4
    assert result["data"]["validation"] == {
        "check_digits_valid": False,
        "dates_valid": True,
        "line_lengths_valid": False,
        "manual_review_required": True,
    }


def test_td3_parser_rejects_truncated_data_line_when_field_check_digits_fail():
    line1, line2 = _td3_sample()
    invalid_line2 = (
        line2[:9]
        + ("0" if line2[9] != "0" else "1")
        + line2[10:-1]
    )

    result = parse_mrz(f"{line1}\n{invalid_line2}")

    assert result["data"] is None
    assert result["mrz_lines"] == []


def test_ocr_response_does_not_trust_td3_fields_when_composite_check_is_missing():
    from app.main import _build_ocr_response
    from app.ocr_engine import OCRDocument, OCRPage

    line1, line2 = _td3_sample()
    response = _build_ocr_response(
        "synthetic-passport.pdf",
        "passport",
        OCRDocument(
            pages=[
                OCRPage(
                    page=1,
                    text=f"{line1}\n{line2[:-1]}",
                    confidence=0.9,
                )
            ],
            metrics={"page_count": 1, "ocr_engine": "paddleocr"},
        ),
    )

    assert response.fields == {}
    assert response.missing_fields == [
        "passportNumber",
        "fullName",
        "dateOfBirth",
        "expiryDate",
        "nationality",
    ]
    assert response.status == "manual_review"
    assert response.ai_analysis["mrz"]["status"] == "NEEDS_MANUAL_REVIEW"
    assert response.ai_analysis["mrz"]["valid_check_digits"] == 3
    assert response.ai_analysis["mrz"]["total_check_digits"] == 4
    assert response.ai_analysis["mrz"]["data"]["validation"] == {
        "check_digits_valid": False,
        "dates_valid": True,
        "line_lengths_valid": False,
        "manual_review_required": True,
    }


def test_td3_parser_corrects_ocr_confusions_only_in_positioned_fields():
    line1 = "P<KHMKONG<<BOB".ljust(44, "<")
    number = "N02619339"
    birth = "040513"
    expiry = "380429"
    optional = "N0002996823<<<"
    line2 = (
        number
        + calculate_check_digit(number)
        + "KHM"
        + birth
        + calculate_check_digit(birth)
        + "M"
        + expiry
        + calculate_check_digit(expiry)
        + optional
        + calculate_check_digit(optional)
    )
    composite = (
        line2[0:10] + line2[13:20] + line2[21:43]
    )
    line2 = line2[:43] + calculate_check_digit(composite)
    ocr_line2 = (
        line2[:1]
        + "O"
        + line2[2:13]
        + "O"
        + line2[14:22]
        + "B"
        + line2[23:]
    )

    result = parse_mrz(f"{line1}\n{ocr_line2}")

    assert result["status"] == "VALID"
    assert result["data"]["passport_number"] == "N02619339"
    assert result["data"]["date_of_birth"] == "2004-05-13"
    assert result["data"]["expiry_date"] == "2038-04-29"
    assert result["data"]["given_names"] == "BOB"


def test_td3_parser_preserves_full_name_and_name_line_provenance():
    line1 = "P<KHMEXAMPLE<<JANE<ALICE".ljust(44, "<")
    _, line2 = _td3_sample()

    result = parse_mrz(f"{line1}\n{line2}")

    assert result["data"]["surname"] == "EXAMPLE"
    assert result["data"]["given_names"] == "JANE ALICE"
    assert result["data"]["full_name"] == "EXAMPLE JANE ALICE"
    assert result["field_lines"]["full_name"] == line1


def test_td3_parser_keeps_data_but_requests_review_when_a_check_digit_fails():
    line1, line2 = _td3_sample()
    invalid = line2[:9] + ("0" if line2[9] != "0" else "1") + line2[10:]
    result = parse_mrz(f"{line1}\n{invalid}")

    assert result["status"] == "NEEDS_MANUAL_REVIEW"
    assert result["data"] is not None
    assert result["data"]["passport_number"] == "N02619339"
    assert result["data"]["surname"] == "KONG"
    assert result["data"]["given_names"] == "RATHA"
    assert result["data"]["full_name"] == "KONG RATHA"
    assert result["data"]["check_digits"]["passport_number"] is False


def test_td3_parser_extracts_name_from_near_complete_name_line_but_requires_review():
    line1, line2 = _td3_sample()
    truncated_name_line = line1[:41]

    result = parse_mrz(f"{truncated_name_line}\n{line2}")

    assert result["status"] == "NEEDS_MANUAL_REVIEW"
    assert result["data"]["surname"] == "KONG"
    assert result["data"]["given_names"] == "RATHA"
    assert result["data"]["full_name"] == "KONG RATHA"
    assert all(result["data"]["check_digits"].values())


def test_td3_parser_trims_filler_tail_and_keeps_real_names_ending_in_k():
    _, line2 = _td3_sample()
    line1 = "P<KHMKONG<<PATRICK" + "<" * 26

    result = parse_mrz(f"{line1}\n{line2}")

    assert result["data"]["surname"] == "KONG"
    assert result["data"]["given_names"] == "PATRICK"
    assert result["data"]["full_name"] == "KONG PATRICK"


def test_td3_parser_normalizes_repeated_name_separators_and_padding():
    _, line2 = _td3_sample()
    line1 = "P<KHMKONG<<<JANE<<MARY" + "<" * 20

    result = parse_mrz(f"{line1}\n{line2}")

    assert result["data"]["surname"] == "KONG"
    assert result["data"]["given_names"] == "JANE MARY"
    assert result["data"]["full_name"] == "KONG JANE MARY"


def test_truncated_mrz_is_not_trusted_without_visual_name():
    from app.main import _build_ocr_response
    from app.ocr_engine import OCRDocument, OCRPage

    line1, line2 = _td3_sample()
    response = _build_ocr_response(
        "synthetic-passport.jpg",
        "passport",
        OCRDocument(
            pages=[
                OCRPage(
                    page=1,
                    text=f"{line1[:41]}\n{line2}",
                    confidence=0.463,
                )
            ],
            metrics={"page_count": 1},
        ),
    )

    assert response.fields == {}
    assert response.confidence == 0.463
    assert response.status == "manual_review"
    assert response.ai_analysis["mrz"]["status"] == "NEEDS_MANUAL_REVIEW"


def test_invalid_full_page_and_crop_mrz_are_not_trusted():
    from app.main import _build_ocr_response
    from app.ocr_engine import OCRDocument, OCRPage

    _, line2 = _td3_sample()
    invalid_line2 = line2[:9] + (
        "0" if line2[9] != "0" else "1"
    ) + line2[10:]
    full_page_line = "P<KHMKONG<<RATHASK<<" + "K" * 24
    crop_line = "P<KHMKONG<<RATHA".ljust(44, "<")
    response = _build_ocr_response(
        "synthetic-passport.jpg",
        "passport",
        OCRDocument(
            pages=[
                OCRPage(
                    page=1,
                    text=f"{full_page_line}\n{invalid_line2}",
                    confidence=0.463,
                    boxes=[
                        {"text": full_page_line, "confidence": 0.20},
                        {"text": invalid_line2, "confidence": 0.39},
                    ],
                )
            ],
            metrics={"page_count": 1},
            mrz_regions=[
                OCRPage(
                    page=1,
                    text=f"{crop_line}\n{invalid_line2}",
                    confidence=0.455,
                    boxes=[
                        {"text": crop_line, "confidence": 0.7082},
                        {"text": invalid_line2, "confidence": 0.0383},
                    ],
                )
            ],
        ),
    )

    assert response.fields == {}
    assert response.missing_fields == [
        "passportNumber",
        "fullName",
        "dateOfBirth",
        "expiryDate",
        "nationality",
    ]
    assert response.confidence == 0.463
    assert response.status == "manual_review"
    assert response.ai_analysis["mrz"]["status"] == "NEEDS_MANUAL_REVIEW"
    assert response.ai_analysis["mrz"]["data"]["check_digits"]["passport_number"] is False


def test_valid_mrz_crop_supplies_all_identity_fields_when_full_page_mrz_is_missing():
    from app.main import _build_ocr_response
    from app.ocr_engine import OCRDocument, OCRPage

    line1, line2 = _td3_sample()
    response = _build_ocr_response(
        "synthetic-passport.jpg",
        "passport",
        OCRDocument(
            pages=[OCRPage(page=1, text="PASSPORT\nNationality", confidence=0.91)],
            metrics={"page_count": 1},
            mrz_regions=[
                OCRPage(
                    page=1,
                    text=f"{line1}\n{line2}",
                    confidence=0.88,
                )
            ],
        ),
    )

    assert response.fields["passportNumber"] == "N02619339"
    assert response.fields["fullName"] == "KONG RATHA"
    assert response.fields["dateOfBirth"] == "1986-05-13"
    assert response.fields["expiryDate"] == "2034-04-29"
    assert response.fields["nationality"] == "KHM"
    assert response.missing_fields == []
    assert response.field_evidence["passportNumber"]["source"] == "mrz_region"
    assert response.field_evidence["dateOfBirth"]["source"] == "mrz_region"
    diagnostics = response.ai_analysis["passportDiagnostics"]
    assert diagnostics["rawText"] == response.extracted_text
    assert diagnostics["mrzDetected"] is True
    assert diagnostics["mrzValidationResult"] == "VALID"
    assert diagnostics["extractedFields"]["passportNumber"] == "N02619339"
    assert diagnostics["extractionMethod"]["passportNumber"] == "mrz_region"
    assert diagnostics["fieldConfidence"]["passportNumber"] == 0.88
    assert diagnostics["failureReason"] is None


def test_unreadable_or_incomplete_mrz_does_not_invent_fields():
    result = parse_mrz("P<KHMKONG<<RATHA\nNO26193396KHM")

    assert result["status"] == "NEEDS_MANUAL_REVIEW"
    assert result["data"] is None
    assert result["mrz_lines"] == []


def test_td3_data_line_fallback_extracts_checkable_fields_without_inventing_name():
    _, line2 = _td3_sample()
    result = parse_mrz(line2)

    assert result["status"] == "NEEDS_MANUAL_REVIEW"
    assert result["data"]["passport_number"] == "N02619339"
    assert result["data"]["date_of_birth"] == "1986-05-13"
    assert result["data"]["expiry_date"] == "2034-04-29"
    assert result["data"]["surname"] == ""


def test_jpeg_preprocessing_upscales_without_changing_aspect_ratio():
    from io import BytesIO

    from PIL import Image

    from app.ocr_engine import OCRService

    source = Image.new("RGB", (320, 200), "white")
    buffer = BytesIO()
    source.save(buffer, format="JPEG")
    image, _ = OCRService()._decode_image(buffer.getvalue())

    height, width = image.shape[:2]
    assert max(width, height) >= OCRService().min_image_side
    assert abs((width / height) - (320 / 200)) < 0.02


def test_passport_mrz_crop_runs_a_separate_ocr_pass_without_raising_page_confidence(
    monkeypatch,
):
    import numpy as np

    from app.ocr_engine import OCRService

    service = OCRService()
    image = np.zeros((1000, 708, 3), dtype=np.uint8)
    calls = []

    def recognize(region):
        calls.append(region.shape)
        if len(calls) == 1:
            return "full page", 0.463, []
        return "P<KHMKONG<<RATHA", 0.455, [
            {"text": "P<KHMKONG<<RATHA", "confidence": 0.7082}
        ]

    monkeypatch.setattr(service, "_ensure_initialized", lambda: None)
    monkeypatch.setattr(service, "_decode_image", lambda _data: (image.copy(), 0.0))
    monkeypatch.setattr(service, "_recognize", recognize)

    document = service.process_document(
        b"synthetic image",
        "jpg",
        passport_mrz=True,
    )

    assert len(calls) == 2
    assert calls[0] == image.shape
    assert calls[1][0] == 360
    assert calls[1][1] == 1416
    assert document.confidence == 0.463
    assert document.mrz_regions[0].confidence == 0.455


def test_passport_layout_with_ocr_filler_noise_still_extracts_fields():
    from app.main import _build_ocr_response
    from app.ocr_engine import OCRDocument, OCRPage

    text = "\n".join(
        [
            "RATHA",
            "KONG",
            "CAMBODIAN",
            "13 May 1986",
            "29 Apr 2024",
            "P<KHMKONG<<RATHA<<<<<<< <<< KK 6K KK KKK KKK KKK KKK KKK",
            "N026193396KHM8605135F3404296N0002996823<<<88",
        ]
    )
    response = _build_ocr_response(
        "IMG_0064.jpeg",
        "passport",
        OCRDocument(
            pages=[OCRPage(page=1, text=text, confidence=0.91)],
            metrics={"page_count": 1},
        ),
    )

    assert response.fields["passportNumber"] == "N02619339"
    assert response.fields["fullName"] == "KONG RATHA"
    assert response.fields["dateOfBirth"] == "1986-05-13"
    assert response.fields["expiryDate"] == "2034-04-29"
    assert response.fields["nationality"] == "KHM"
    assert response.fields["gender"] == "F"
    assert response.missing_fields == []


def test_passport_visible_name_fallback_supports_separate_label_lines():
    from app.main import fallback_extract_fields

    fields = fallback_extract_fields(
        "PASSPORT\nSurname\nExample\nGiven Names\nJane Alice\n"
        "Nationality\nCambodian",
        "passport",
    )

    assert fields["surname"] == "Example"
    assert fields["givenNames"] == "Jane Alice"
    assert fields["fullName"] == "Example Jane Alice"


def test_passport_visual_zone_extracts_values_below_their_labels():
    from app.main import fallback_extract_fields

    fields = fallback_extract_fields(
        "PASSPORT\nPassport No.\nAB1234567\nNationality\nCambodian\n"
        "Date of birth\n13 May 1986\nDate of expiry\n29 Apr 2034\n"
        "Country of issue\nCambodia",
        "passport",
    )

    assert fields["passportNumber"] == "AB1234567"
    assert fields["nationality"] == "Cambodian"
    assert fields["dateOfBirth"] == "1986-05-13"
    assert fields["expiryDate"] == "2034-04-29"
    assert fields["issuingCountry"] == "Cambodia"


def test_passport_visible_name_fallback_supports_bilingual_passport_labels():
    from app.main import fallback_extract_fields

    fields = fallback_extract_fields(
        "PASSPORT\nSurname / Nom\nExample\n"
        "Given names / Prénoms\nJane Alice\nNationality\nCambodian",
        "passport",
    )

    assert fields["surname"] == "Example"
    assert fields["givenNames"] == "Jane Alice"
    assert fields["fullName"] == "Example Jane Alice"


def test_passport_visible_name_fallback_keeps_combined_name_label_support():
    from app.main import fallback_extract_fields

    fields = fallback_extract_fields(
        "PASSPORT\nSurname / Given names: KONG RATHA",
        "passport",
    )

    assert fields["fullName"] == "KONG RATHA"
    assert "surname" not in fields
    assert "givenNames" not in fields


def test_passport_ocr_uses_printed_name_and_preserves_ocr_confidence():
    from app.main import _build_ocr_response
    from app.ocr_engine import OCRDocument, OCRPage

    response = _build_ocr_response(
        "synthetic-passport.jpg",
        "passport",
        OCRDocument(
            pages=[
                OCRPage(
                    page=1,
                    text="PASSPORT\nSurname: KONG\nGiven names: RATHA",
                    confidence=0.77,
                )
            ],
            metrics={"page_count": 1},
        ),
    )

    assert response.fields["surname"] == "KONG"
    assert response.fields["givenNames"] == "RATHA"
    assert response.fields["fullName"] == "KONG RATHA"
    assert response.field_evidence["fullName"]["source"] == "labelled_ocr"
    assert response.field_evidence["fullName"]["confidence"] == 0.77


def test_public_passport_extraction_keeps_canonical_fields_and_legacy_dates():
    from app.main import extract_fields

    line1, line2 = _td3_sample()
    fields = extract_fields(f"{line1}\n{line2}", "passport")

    assert fields["passportNumber"] == "N02619339"
    assert fields["fullName"] == "KONG RATHA"
    assert fields["dateOfBirth"] == "1986-05-13"
    assert fields["expiryDate"] == "2034-04-29"
    assert fields["nationality"] == "KHM"
    assert fields["passportDateOfBirth"] == fields["dateOfBirth"]
    assert fields["passportExpiryDate"] == fields["expiryDate"]


def test_mrz_merge_combines_name_components_when_full_name_is_missing():
    from app.main import _merge_mrz_fields

    fields = _merge_mrz_fields(
        {},
        "",
        "passport",
        {
            "status": "VALID",
            "data": {
                "full_name": None,
                "surname": "KONG",
                "given_names": "RATHA",
            },
        },
    )

    assert fields["surname"] == "KONG"
    assert fields["givenNames"] == "RATHA"
    assert fields["fullName"] == "KONG RATHA"


def test_invalid_checksum_mrz_fields_are_not_trusted():
    from app.main import _merge_mrz_fields

    line1, line2 = _td3_sample()
    invalid_line2 = line2[:9] + ("0" if line2[9] != "0" else "1") + line2[10:]
    mrz = parse_mrz(f"{line1}\n{invalid_line2}")

    fields = _merge_mrz_fields(
        {},
        f"{line1}\n{invalid_line2}",
        "passport",
        mrz,
    )

    assert fields == {}
    assert mrz["status"] == "NEEDS_MANUAL_REVIEW"
    assert mrz["data"]["check_digits"]["passport_number"] is False


def test_mrz_merge_normalizes_filler_and_repeated_whitespace():
    from app.main import _merge_mrz_fields

    fields = _merge_mrz_fields(
        {},
        "",
        "passport",
        {
            "status": "VALID",
            "data": {
                "full_name": "  KONG<<  RATHA  ",
                "surname": "KONG",
                "given_names": "RATHA",
            }
        },
    )

    assert fields["fullName"] == "KONG RATHA"


def test_mrz_merge_does_not_invent_missing_name_components():
    from app.main import _merge_mrz_fields

    for data, expected_component in (
        ({"surname": None, "given_names": "RATHA"}, ("givenNames", "RATHA")),
        ({"surname": "KONG", "given_names": None}, ("surname", "KONG")),
    ):
        fields = _merge_mrz_fields(
            {},
            "",
            "passport",
            {"status": "VALID", "data": {"full_name": None, **data}},
        )

        assert fields[expected_component[0]] == expected_component[1]
        assert "fullName" not in fields


def test_mrz_merge_tolerates_missing_or_none_data_without_losing_printed_name():
    from app.main import _merge_mrz_fields

    for mrz in (None, {}, {"data": None}, {"data": {"surname": None}}):
        fields = _merge_mrz_fields(
            {"fullName": "Printed Name"},
            "",
            "passport",
            mrz,
        )

        assert fields["fullName"] == "Printed Name"


def test_mrz_merge_preserves_a_nonempty_printed_name():
    from app.main import _merge_mrz_fields

    fields = _merge_mrz_fields(
        {"fullName": "Printed Name"},
        "",
        "passport",
        {
            "status": "VALID",
            "data": {
                "full_name": "MRZ NAME",
                "surname": "MRZ",
                "given_names": "NAME",
            }
        },
    )

    assert fields["fullName"] == "Printed Name"


def test_passport_conflicting_visible_and_mrz_names_keep_visible_evidence_and_flag_review():
    from app.main import _build_ocr_response
    from app.ocr_engine import OCRDocument, OCRPage

    line1, line2 = _td3_sample()
    response = _build_ocr_response(
        "synthetic-passport.jpg",
        "passport",
        OCRDocument(
            pages=[OCRPage(
                page=1,
                text=f"Full Name: Different Person\n{line1}\n{line2}",
                confidence=0.91,
            )],
            metrics={"page_count": 1},
        ),
    )

    assert response.fields["fullName"] == "Different Person"
    assert response.field_evidence["fullName"]["source"] == "labelled_ocr"
    assert response.field_evidence["fullName"]["conflictingValue"] == "KONG RATHA"
    assert any("conflicts" in warning for warning in response.warnings)


def test_passport_without_visible_or_valid_mrz_name_leaves_full_name_missing():
    from app.main import _build_ocr_response
    from app.ocr_engine import OCRDocument, OCRPage

    response = _build_ocr_response(
        "synthetic-passport.jpg",
        "passport",
        OCRDocument(
            pages=[OCRPage(page=1, text="PASSPORT\nNationality: Cambodian", confidence=0.91)],
            metrics={"page_count": 1},
        ),
    )

    assert "fullName" not in response.fields
    assert "fullName" in response.missing_fields
    diagnostics = response.ai_analysis["passportDiagnostics"]
    assert diagnostics["mrzDetected"] is False
    assert "fullName" in diagnostics["failureReason"]


def test_field_evidence_handles_missing_mrz_shapes_without_crashing():
    from app.main import _field_evidence
    from app.ocr_engine import OCRDocument, OCRPage

    processed = OCRDocument(
        pages=[OCRPage(page=1, text="Full Name: Example Person", confidence=0.91)],
        metrics={"page_count": 1},
    )
    for mrz in (None, {}, {"data": None, "field_lines": None}):
        evidence = _field_evidence(
            {"fullName": "Example Person"}, processed, mrz, "passport"
        )
        assert evidence["fullName"]["source"] == "labelled_ocr"

    evidence = _field_evidence(
        {"passportNumber": "P1234567"},
        processed,
        {
            "status": "VALID",
            "data": {"passport_number": "P1234567"},
            "field_lines": None,
            "mrz_lines": ["P1234567<0KHM9001010M3001010<<<<<<<<<<<<<<00"],
        },
        "passport",
    )
    assert evidence["passportNumber"]["source"] == "mrz"


def test_field_evidence_uses_actual_mrz_line_and_ocr_fallback_only_when_supported():
    from app.main import _field_evidence
    from app.ocr_engine import OCRDocument, OCRPage

    processed = OCRDocument(
        pages=[OCRPage(page=1, text="Full Name: Example Person", confidence=0.91)],
        metrics={"page_count": 1},
    )
    mrz = {
        "status": "VALID",
        "data": {"full_name": "EXAMPLE PERSON"},
        "field_lines": {"full_name": "P<KHMEXAMPLE<<PERSON<<<<<<<<<<<<<<<<<<<<<<<<"},
        "mrz_lines": ["P<KHMEXAMPLE<<PERSON<<<<<<<<<<<<<<<<<<<<<<<<"],
    }

    evidence = _field_evidence(
        {"fullName": "Example Person"}, processed, mrz, "passport"
    )
    assert evidence["fullName"]["source"] == "mrz"
    assert evidence["fullName"]["evidenceText"] == mrz["field_lines"]["full_name"]

    fallback = _field_evidence(
        {"fullName": "Example Person"}, processed, {"data": {}}, "passport"
    )
    assert fallback["fullName"]["source"] == "labelled_ocr"


def test_invalid_mrz_uses_visible_passport_values_as_fallback():
    from app.main import _build_ocr_response
    from app.ocr_engine import OCRDocument, OCRPage

    line1, line2 = _td3_sample()
    invalid_line2 = line2[:9] + ("0" if line2[9] != "0" else "1") + line2[10:]
    response = _build_ocr_response(
        "synthetic-passport.jpg",
        "passport",
        OCRDocument(
            pages=[
                OCRPage(
                    page=1,
                    text=(
                        "Passport Number: VISIBLE123\n"
                        "Full Name: Visible Person\n"
                        "Date of Birth: 2 January 1990\n"
                        "Date of Expiry: 31 December 2030\n"
                        "Nationality: Cambodian\n"
                        f"{line1}\n{invalid_line2}"
                    ),
                    confidence=0.91,
                )
            ],
            metrics={"page_count": 1},
        ),
    )

    assert response.fields["passportNumber"] == "VISIBLE123"
    assert response.fields["fullName"] == "Visible Person"
    assert response.fields["dateOfBirth"] == "1990-01-02"
    assert response.fields["expiryDate"] == "2030-12-31"
    assert response.fields["nationality"] == "Cambodian"
    assert response.field_evidence["passportNumber"]["source"] == "labelled_ocr"


def test_jpeg_passport_upload_runs_ocr_and_returns_structured_fields(monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app, ocr_service
    from app.ocr_engine import OCRDocument, OCRPage

    line1, line2 = _td3_sample()

    def fake_initialize():
        ocr_service._initialized = True
        ocr_service._runtime.update(
            engine="paddleocr",
            model="PP-OCRv6_tiny",
            model_version="test",
            device="cpu",
            initialized=True,
        )

    received_options = {}

    def fake_process(_data, _file_type, _cancellation_event, **kwargs):
        received_options.update(kwargs)
        return OCRDocument(
            pages=[OCRPage(page=1, text=f"{line1}\n{line2}", confidence=0.91)],
            metrics={"page_count": 1},
        )

    monkeypatch.setattr(ocr_service, "initialize", fake_initialize)
    monkeypatch.setattr(ocr_service, "process_document", fake_process)
    with TestClient(app) as client:
        response = client.post(
            "/ocr/extract",
            files={"file": ("IMG_0064.jpeg", b"\xff\xd8\xffjpeg", "image/jpeg")},
            data={"requirement_code": "passport"},
        )

    assert response.status_code == 200
    assert received_options["passport_mrz"] is True
    payload = response.json()
    assert payload["document_type"] == "passport"
    assert payload["fields"]["passportNumber"] == "N02619339"
    assert payload["fields"]["surname"] == "KONG"
    assert payload["fields"]["givenNames"] == "RATHA"
    assert payload["fields"]["fullName"] == "KONG RATHA"
    assert payload["field_evidence"]["surname"]["source"] == "mrz"
    assert payload["field_evidence"]["givenNames"]["source"] == "mrz"
    assert payload["field_evidence"]["fullName"]["confidence"] == 0.91
    assert payload["fields"]["dateOfBirth"] == "1986-05-13"
    assert payload["fields"]["expiryDate"] == "2034-04-29"
    assert payload["fields"]["nationality"] == "KHM"
    assert payload["fields"]["gender"] == "F"
    assert payload["fields"]["sex"] == "F"
    assert payload["fields"]["issuingCountry"] == "KHM"
    assert payload["field_evidence"]["sex"]["source"] == "mrz"
    assert payload["field_evidence"]["passportNumber"]["source"] == "mrz"


def test_passport_api_does_not_serialize_fields_from_invalid_mrz(
    monkeypatch,
):
    from fastapi.testclient import TestClient

    from app.main import app, ocr_service
    from app.ocr_engine import OCRDocument, OCRPage

    _, line2 = _td3_sample()
    invalid_line2 = line2[:9] + (
        "0" if line2[9] != "0" else "1"
    ) + line2[10:]
    full_page_line = "P<KHMKONG<<RATHASK<<" + "K" * 24
    regional_line = "P<KHMKONG<<RATHA".ljust(44, "<")

    def fake_initialize():
        ocr_service._initialized = True
        ocr_service._runtime.update(
            engine="tesseract",
            model="tesseract",
            model_version="test",
            device="cpu",
            initialized=True,
        )

    def fake_process(_data, _file_type, _cancellation_event, **kwargs):
        assert kwargs["passport_mrz"] is True
        return OCRDocument(
            pages=[
                OCRPage(
                    page=1,
                    text=f"{full_page_line}\n{invalid_line2}",
                    confidence=0.463,
                    boxes=[
                        {"text": full_page_line, "confidence": 0.20},
                        {"text": invalid_line2, "confidence": 0.39},
                    ],
                )
            ],
            metrics={"page_count": 1},
            mrz_regions=[
                OCRPage(
                    page=1,
                    text=f"{regional_line}\n{invalid_line2}",
                    confidence=0.455,
                    boxes=[
                        {"text": regional_line, "confidence": 0.7082},
                        {"text": invalid_line2, "confidence": 0.0383},
                    ],
                )
            ],
        )

    monkeypatch.setattr(ocr_service, "initialize", fake_initialize)
    monkeypatch.setattr(ocr_service, "process_document", fake_process)
    with TestClient(app) as client:
        response = client.post(
            "/ocr/extract",
            files={"file": ("passport.jpeg", b"\xff\xd8\xffjpeg", "image/jpeg")},
            data={"requirement_code": "passport"},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["fields"] == {}
    assert payload["missing_fields"] == [
        "passportNumber",
        "fullName",
        "dateOfBirth",
        "expiryDate",
        "nationality",
    ]
    assert payload["confidence"] == 0.463
    assert payload["status"] == "manual_review"
    assert payload["ai_analysis"]["mrz"]["status"] == "NEEDS_MANUAL_REVIEW"
    assert payload["ai_analysis"]["passportDiagnostics"]["fieldFailureReasons"]


def test_unreadable_jpeg_upload_returns_ocr_failure_without_fields(monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app, ocr_service
    from app.ocr_engine import OCRDocument, OCRPage

    def fake_initialize():
        ocr_service._initialized = True

    def fake_process(_data, _file_type, _cancellation_event, **_kwargs):
        return OCRDocument(
            pages=[OCRPage(page=1, text="", confidence=0.0)],
            metrics={"page_count": 1},
        )

    monkeypatch.setattr(ocr_service, "initialize", fake_initialize)
    monkeypatch.setattr(ocr_service, "process_document", fake_process)
    with TestClient(app) as client:
        response = client.post(
            "/ocr/extract",
            files={"file": ("unreadable.jpeg", b"\xff\xd8\xffjpeg", "image/jpeg")},
            data={"requirement_code": "passport"},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["fields"] == {}
    assert payload["confidence"] == 0.0
    assert payload["status"] == "manual_review"


def test_td3_parser_recovers_two_mrz_rows_when_ocr_removes_the_line_break():
    line1, line2 = _td3_passport(
        "DOE", "JANE<ALICE", "A12345678", "USA",
        "900101", "F", "300630", "USA",
    )
    result = parse_mrz(f"{line1}{line2}")

    assert result["status"] == "VALID"
    assert result["data"]["surname"] == "DOE"
    assert result["data"]["given_names"] == "JANE ALICE"
    assert result["data"]["passport_number"] == "A12345678"
    assert result["data"]["nationality"] == "USA"


def test_passport_extraction_normalizes_document_type_without_holder_specific_values():
    from app.main import extract_fields

    line1, line2 = _td3_passport(
        "SMITH", "ROBERT<JAMES", "B98765432", "GBR",
        "821231", "M", "290228", "GBR",
    )
    fields = extract_fields(f"{line1}\n{line2}", " Passport ")

    assert fields["fullName"] == "SMITH ROBERT JAMES"
    assert fields["passportNumber"] == "B98765432"
    assert fields["nationality"] == "GBR"
