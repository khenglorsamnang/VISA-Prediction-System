from pathlib import Path
import re
import shutil

path = Path("ai_service/app/ocr_engine.py")

if not path.exists():
    raise SystemExit(f"ERROR: File not found: {path}")

source = path.read_text(encoding="utf-8")
original = source

# --------------------------------------------------
# 1. Backup original file
# --------------------------------------------------
backup = path.with_suffix(".py.before_render_optimization.bak")
if not backup.exists():
    shutil.copy2(path, backup)
    print(f"Backup created: {backup}")

# --------------------------------------------------
# 2. Reduce image size, DPI, batch and workers
# --------------------------------------------------
old_settings = '''        self.dpi = max(72, int(os.getenv("OCR_DPI", "180")))
        self.max_pdf_pages = self._positive_integer(
            os.getenv("OCR_MAX_PAGES", "100"), "OCR_MAX_PAGES"
        )
        self.batch_size = self._positive_integer(
            os.getenv("OCR_BATCH_SIZE", "10"), "OCR_BATCH_SIZE"
        )
        self.max_image_side = max(1000, int(os.getenv("OCR_MAX_IMAGE_SIDE", "3200")))
        self.min_image_side = max(
            800,
            min(
                self.max_image_side,
                int(os.getenv("OCR_MIN_IMAGE_SIDE", "1400")),
            ),
        )
        self.detection_limit_side_len = max(
            320, int(os.getenv("OCR_DETECTION_LIMIT_SIDE_LEN", "960"))
        )
        self.workers = max(1, min(2, int(os.getenv("OCR_WORKERS", "2"))))
        self.model_size = os.getenv("OCR_MODEL_SIZE", "auto").strip().lower()'''

new_settings = '''        # Render Free has a strict memory limit. Keep OCR processing
        # conservative to prevent the worker from being restarted by OOM.
        self.dpi = max(72, int(os.getenv("OCR_DPI", "120")))
        self.max_pdf_pages = self._positive_integer(
            os.getenv("OCR_MAX_PAGES", "100"), "OCR_MAX_PAGES"
        )
        self.batch_size = 1
        self.max_image_side = max(
            800, int(os.getenv("OCR_MAX_IMAGE_SIDE", "1800"))
        )
        self.min_image_side = max(
            600,
            min(
                self.max_image_side,
                int(os.getenv("OCR_MIN_IMAGE_SIDE", "1000")),
            ),
        )
        self.detection_limit_side_len = max(
            320, int(os.getenv("OCR_DETECTION_LIMIT_SIDE_LEN", "640"))
        )
        self.workers = 1
        self.model_size = os.getenv("OCR_MODEL_SIZE", "tiny").strip().lower()'''

if old_settings not in source:
    raise SystemExit("ERROR: OCR settings block did not match. No changes made.")

source = source.replace(old_settings, new_settings, 1)

# --------------------------------------------------
# 3. Force single-thread CPU configuration
# --------------------------------------------------
old_threads = '''        cpu_count = self._hardware.get("logical_cpu_count") or 2
        os.environ.setdefault("OMP_NUM_THREADS", "1")
        os.environ.setdefault("MKL_NUM_THREADS", "1")
        os.environ.setdefault(
            "PADDLE_PDX_CPU_NUM_THREADS", str(min(4, max(1, cpu_count)))
        )
        os.environ.setdefault("PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT", "false")'''

new_threads = '''        # Explicitly limit CPU threads for small Render instances.
        os.environ["OMP_NUM_THREADS"] = "1"
        os.environ["MKL_NUM_THREADS"] = "1"
        os.environ["OPENBLAS_NUM_THREADS"] = "1"
        os.environ["PADDLE_PDX_CPU_NUM_THREADS"] = "1"
        os.environ["PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT"] = "false"'''

if old_threads not in source:
    raise SystemExit("ERROR: CPU thread block did not match. No changes made.")

source = source.replace(old_threads, new_threads, 1)

# --------------------------------------------------
# 4. Replace PaddleOCR model initialization
# --------------------------------------------------
model_pattern = re.compile(
    r"    def _create_paddle_model\(.*?(?=    def _prepare_tesseract\()",
    re.S,
)

new_model_method = '''    def _create_paddle_model(
        self,
        paddle_ocr_type: Any,
        model_size: str,
        device: str,
    ) -> None:
        # Disable auxiliary models to reduce RAM consumption.
        # Detection and recognition remain enabled.
        self._model = paddle_ocr_type(
            text_detection_model_name=f"PP-OCRv6_{model_size}_det",
            text_recognition_model_name=f"PP-OCRv6_{model_size}_rec",
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            text_recognition_batch_size=1,
            text_det_limit_side_len=self.detection_limit_side_len,
            text_det_limit_type="max",
            device=device,
        )

'''

source, model_count = model_pattern.subn(new_model_method, source, count=1)

if model_count != 1:
    raise SystemExit("ERROR: Could not safely replace PaddleOCR method.")

# --------------------------------------------------
# 5. Replace PDF processing with sequential processing
# --------------------------------------------------
pdf_pattern = re.compile(
    r"    def _process_pdf\(.*?(?=    def _render_pdf_page\()",
    re.S,
)

new_pdf_method = '''    def _process_pdf(
        self,
        data: bytes,
        cancellation_event: threading.Event | None,
        progress_callback: Callable[[int, int], None] | None = None,
    ) -> tuple[list[OCRPage], list[dict[str, Any]]]:
        pages: list[OCRPage] = []
        failed_pages: list[dict[str, Any]] = []
        scanned_indices: list[int] = []
        processed_count = 0

        try:
            with pymupdf.open(stream=data, filetype="pdf") as document:
                if document.needs_pass:
                    raise ValueError("Password-protected PDF is not supported.")

                page_count = len(document)

                if page_count == 0:
                    raise ValueError("PDF contains no pages.")

                if page_count > self.max_pdf_pages:
                    raise PDFPageLimitError(page_count, self.max_pdf_pages)

                if progress_callback:
                    progress_callback(0, page_count)

                # Read embedded text first. Only scanned pages need OCR.
                for index in range(page_count):
                    self._check_cancelled(cancellation_event)

                    try:
                        native_text = (
                            document.load_page(index).get_text("text").strip()
                        )
                    except Exception as exc:
                        logger.exception(
                            "Could not read PDF page text: page=%s",
                            index + 1,
                        )
                        message = f"Could not read page text: {exc}"

                        pages.append(
                            OCRPage(
                                page=index + 1,
                                method="ocr",
                                status="OCR_FAILED",
                                error=message,
                            )
                        )
                        failed_pages.append(
                            {"page": index + 1, "error": message}
                        )
                        processed_count += 1

                        if progress_callback:
                            progress_callback(processed_count, page_count)

                        continue

                    if len(native_text) >= 20:
                        pages.append(
                            OCRPage(
                                page=index + 1,
                                text=native_text,
                                confidence=None,
                                method="embedded_text",
                                status="OCR_COMPLETED",
                            )
                        )
                        processed_count += 1

                        if progress_callback:
                            progress_callback(processed_count, page_count)
                    else:
                        pages.append(
                            OCRPage(
                                page=index + 1,
                                method="ocr",
                                status="OCR_PROCESSING",
                            )
                        )
                        scanned_indices.append(index)

        except (ValueError, RuntimeError):
            raise
        except Exception as exc:
            raise OCRProcessingError(
                f"PDF processing failed: {exc}"
            ) from exc

        # Process exactly one scanned PDF page at a time.
        # This avoids keeping multiple rendered pages in memory.
        for page_index in scanned_indices:
            self._check_cancelled(cancellation_event)

            image = None
            render_seconds = 0.0
            page_started = time.perf_counter()

            try:
                image, render_seconds = self._render_pdf_page(
                    data,
                    page_index,
                )

                self._check_cancelled(cancellation_event)

                text, confidence, boxes = self._recognize(image)

                pages[page_index] = OCRPage(
                    page=page_index + 1,
                    text=text,
                    confidence=confidence,
                    method="ocr",
                    boxes=boxes,
                    render_seconds=round(render_seconds, 3),
                    ocr_seconds=round(
                        time.perf_counter() - page_started - render_seconds,
                        3,
                    ),
                )

            except OCRCancelledError:
                raise

            except Exception as exc:
                logger.exception(
                    "Could not process PDF page: page=%s",
                    page_index + 1,
                )

                message = str(exc) or "OCR failed for this page."

                pages[page_index] = OCRPage(
                    page=page_index + 1,
                    method="ocr",
                    status="OCR_FAILED",
                    error=message,
                    render_seconds=round(render_seconds, 3),
                    ocr_seconds=round(
                        time.perf_counter() - page_started - render_seconds,
                        3,
                    ),
                )

                failed_pages.append(
                    {
                        "page": page_index + 1,
                        "error": message,
                    }
                )

            finally:
                # Release each page before moving to the next page.
                if image is not None:
                    del image

            processed_count += 1

            if progress_callback:
                progress_callback(processed_count, len(pages))

            logger.info(
                "Processed PDF page %s/%s render=%.3fs",
                page_index + 1,
                len(pages),
                render_seconds,
            )

        failed_pages.sort(key=lambda item: item["page"])

        return pages, failed_pages

'''

source, pdf_count = pdf_pattern.subn(new_pdf_method, source, count=1)

if pdf_count != 1:
    raise SystemExit("ERROR: Could not safely replace PDF processing method.")

# --------------------------------------------------
# 6. Remove unused as_completed import
# --------------------------------------------------
source = source.replace(
    "from concurrent.futures import ThreadPoolExecutor, as_completed",
    "from concurrent.futures import ThreadPoolExecutor",
    1,
)

# --------------------------------------------------
# 7. Save only after every replacement succeeds
# --------------------------------------------------
if source == original:
    raise SystemExit("ERROR: No changes were applied.")

path.write_text(source, encoding="utf-8")

print()
print("SUCCESS: OCR engine updated.")
print(f"Updated file: {path}")
print(f"Backup file:  {backup}")
print()
print("Changes:")
print("- Default PaddleOCR model: tiny")
print("- PDF DPI: 120")
print("- One PDF page processed at a time")
print("- One OCR worker")
print("- Smaller image dimensions")
print("- Auxiliary PaddleOCR models disabled")
print("- CPU threads limited to one")
