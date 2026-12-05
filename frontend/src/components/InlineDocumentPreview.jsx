import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  getSelectedFilePreviewDetails,
  getPdfThumbnailScale,
  getPdfPreviewScale,
  cleanupPdfThumbnailResources,
  stepPdfPage,
  stepPdfZoom,
} from "./documentPreview";

function PdfPageCanvas({
  url,
  fileName,
  pageNumber = 1,
  zoom = null,
  compact = false,
  onPageCount,
}) {
  const { t } = useTranslation();
  const viewportRef = useRef(null);
  const canvasRef = useRef(null);
  const loadingTaskRef = useRef(null);
  const pdfDocumentRef = useRef(null);
  const loadRequestIdRef = useRef(0);
  const renderRequestIdRef = useRef(0);
  const onPageCountRef = useRef(onPageCount);
  const [pdfLoadState, setPdfLoadState] = useState({
    source: "",
    document: null,
    error: false,
  });
  const [renderError, setRenderError] = useState(false);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    onPageCountRef.current = onPageCount;
  }, [onPageCount]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return undefined;

    const updateSize = () => {
      const { width, height } = viewport.getBoundingClientRect();
      setViewportSize((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      );
    };
    if (typeof ResizeObserver === "undefined") {
      const frame = window.requestAnimationFrame(updateSize);
      window.addEventListener("resize", updateSize);
      return () => {
        window.cancelAnimationFrame(frame);
        window.removeEventListener("resize", updateSize);
      };
    }

    const observer = new ResizeObserver(updateSize);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;
    const isStaleRequest = () => loadRequestIdRef.current !== requestId;

    const loadPdf = async () => {
      const [pdfjs, worker] = await Promise.all([
        import("pdfjs-dist"),
        import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
      ]);
      if (isStaleRequest()) return;
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      const loadingTask = pdfjs.getDocument({ url });
      loadingTaskRef.current = loadingTask;
      const pdfDocument = await loadingTask.promise;
      if (isStaleRequest()) return;
      pdfDocumentRef.current = pdfDocument;
      if (isStaleRequest()) return;
      setPdfLoadState({ source: url, document: pdfDocument, error: false });
      onPageCountRef.current?.(pdfDocument.numPages);
    };

    void loadPdf().catch(() => {
      if (!isStaleRequest()) {
        setPdfLoadState({ source: url, document: null, error: true });
      }
    });

    return () => {
      if (loadRequestIdRef.current === requestId) {
        loadRequestIdRef.current += 1;
      }
      const cleanup = cleanupPdfThumbnailResources({
        loadingTask: loadingTaskRef.current,
      });
      if (cleanup && typeof cleanup.catch === "function") {
        void cleanup.catch((cleanupError) => {
          console.error("Failed to clean up PDF loading resources", cleanupError);
        });
      }
      loadingTaskRef.current = null;
      pdfDocumentRef.current = null;
    };
  }, [url]);

  useEffect(() => {
    const pdfDocument =
      pdfLoadState.source === url ? pdfDocumentRef.current : null;
    const canvas = canvasRef.current;
    const viewport = viewportRef.current;
    if (
      !pdfDocument ||
      !canvas ||
      !viewport ||
      viewportSize.width <= 0 ||
      viewportSize.height <= 0
    ) {
      return undefined;
    }

    const requestId = renderRequestIdRef.current + 1;
    renderRequestIdRef.current = requestId;
    const isStaleRequest = () => renderRequestIdRef.current !== requestId;
    const renderState = { task: null };
    const renderErrorKey = `${url}:${pageNumber}:${zoom}:${compact}:${viewportSize.width}:${viewportSize.height}`;

    const renderPage = async () => {
      const safePage = Math.min(
        pdfDocument.numPages,
        Math.max(1, Math.floor(pageNumber) || 1),
      );
      const page = await pdfDocument.getPage(safePage);
      if (isStaleRequest()) return;

      const pageSize = page.getViewport({ scale: 1 });
      const padding = compact ? 12 : 24;
      const availableWidth = Math.max(1, viewportSize.width - padding);
      const availableHeight = Math.max(1, viewportSize.height - padding);
      const scale = compact
        ? getPdfThumbnailScale(
            pageSize.width,
            pageSize.height,
            availableWidth,
            availableHeight,
          )
        : getPdfPreviewScale(
            pageSize.width,
            pageSize.height,
            availableWidth,
            availableHeight,
            "width",
            zoom ?? 100,
          );
      if (!scale) throw new Error("Unable to size PDF page");

      const pageViewport = page.getViewport({ scale });
      const outputScale = Math.min(window.devicePixelRatio || 1, 2);
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("Unable to create PDF page canvas");
      canvas.width = Math.ceil(pageViewport.width * outputScale);
      canvas.height = Math.ceil(pageViewport.height * outputScale);
      canvas.style.width = `${pageViewport.width}px`;
      canvas.style.height = `${pageViewport.height}px`;
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);

      renderState.task = page.render({
        canvasContext: context,
        viewport: pageViewport,
        transform: [outputScale, 0, 0, outputScale, 0, 0],
        background: "#ffffff",
      });
      await renderState.task.promise;
      renderState.task = null;
    };

    void renderPage().catch((error) => {
      if (!isStaleRequest()) {
        setRenderError(renderErrorKey);
        if (error?.name !== "RenderingCancelledException") {
          console.error("Failed to render PDF page", error);
        }
      }
    });

    return () => {
      if (renderRequestIdRef.current === requestId) {
        renderRequestIdRef.current += 1;
      }
      if (typeof renderState.task?.cancel === "function") {
        renderState.task.cancel();
      }
    };
  }, [
    compact,
    pageNumber,
    pdfLoadState.document,
    pdfLoadState.source,
    url,
    viewportSize.height,
    viewportSize.width,
    zoom,
  ]);

  const isPending = pdfLoadState.source !== url || !pdfLoadState.document;
  const hasLoadError =
    pdfLoadState.source === url && pdfLoadState.error;
  const renderErrorKey = `${url}:${pageNumber}:${zoom}:${compact}:${viewportSize.width}:${viewportSize.height}`;
  const errorMessage = t("documentPreviewFailed");

  return (
    <div
      ref={viewportRef}
      className={
        compact
          ? "flex h-full w-full items-center justify-center overflow-hidden bg-white p-1"
          : "h-full w-full overflow-auto bg-white"
      }
    >
      {hasLoadError || renderError === renderErrorKey ? (
        <p
          role="alert"
          aria-label={`${fileName}: ${errorMessage}`}
          className="p-3 text-center text-sm text-red-700"
        >
          {errorMessage}
        </p>
      ) : isPending ? (
        <p role="status" className="p-3 text-sm text-slate-600">
          {t("readingDocument")}
        </p>
      ) : (
        <div
          className={
            compact
              ? "flex h-full w-full items-center justify-center"
              : "flex min-h-full min-w-full items-center justify-center p-3"
          }
        >
          <canvas
            ref={canvasRef}
            aria-label={`${fileName}, page ${pageNumber}`}
            className={
              compact
                ? "max-h-full max-w-full rounded-sm bg-white object-contain"
                : "m-auto block max-w-none flex-none rounded-sm bg-white"
            }
          />
        </div>
      )}
    </div>
  );
}

function PdfFirstPageThumbnail({ url, fileName }) {
  return (
    <PdfPageCanvas
      url={url}
      fileName={fileName}
      pageNumber={1}
      compact
    />
  );
}

export default function InlineDocumentPreview({
  document,
  api,
  file,
  compact = false,
  onClick,
  clickLabel,
}) {
  const { t } = useTranslation();
  const documentId = document?._id || document?.documentId || "";
  const previewSource = file || documentId;
  const previewKind =
    getSelectedFilePreviewDetails(file || document)?.previewKind ||
    "unsupported";
  const [preview, setPreview] = useState({
    source: null,
    url: "",
    error: "",
  });
  const [previewControls, setPreviewControls] = useState({
    source: null,
    page: 1,
    zoom: null,
    expanded: false,
    pdfPageCount: 0,
  });
  const controls =
    previewControls.source === previewSource
      ? previewControls
      : {
          source: previewSource,
          page: 1,
          zoom: null,
          expanded: false,
          pdfPageCount: 0,
        };
  const { page, zoom, expanded, pdfPageCount } = controls;
  const totalPages =
    pdfPageCount || Number(document?.ocrTotalPages) || 0;
  const updatePreviewControls = (updates) => {
    setPreviewControls((current) => {
      const base =
        current.source === previewSource
          ? current
          : {
              source: previewSource,
              page: 1,
              zoom: null,
              expanded: false,
              pdfPageCount: 0,
            };
      return {
        ...base,
        ...(typeof updates === "function" ? updates(base) : updates),
      };
    });
  };

  useEffect(() => {
    if (!previewSource || previewKind === "unsupported") {
      return undefined;
    }

    if (file) {
      const objectUrl = URL.createObjectURL(file);
      let active = true;
      queueMicrotask(() => {
        if (active) setPreview({ source: file, url: objectUrl, error: "" });
      });
      return () => {
        active = false;
        URL.revokeObjectURL(objectUrl);
      };
    }

    const controller = new AbortController();
    let objectUrl = "";
    api
      .get(`/documents/${encodeURIComponent(documentId)}/content`, {
        responseType: "blob",
        signal: controller.signal,
      })
      .then((response) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(response.data);
        setPreview({ source: documentId, url: objectUrl, error: "" });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPreview({
            source: documentId,
            url: "",
            error: t("documentPreviewFailed"),
          });
        }
      });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, documentId, file, previewKind, previewSource, t]);

  if (previewKind === "unsupported") {
    return (
      <p className="text-sm text-slate-600">
        {t("documentPreviewUnavailable")}
      </p>
    );
  }
  if (preview.source !== previewSource) {
    return (
      <p role="status" className="text-sm text-slate-600">
        {t("readingDocument")}
      </p>
    );
  }
  if (preview.error) {
    return (
      <p role="alert" className="text-sm text-red-700">
        {preview.error}
      </p>
    );
  }
  if (!preview.url) return null;

  const fileName =
    file?.name || document?.fileName || t("uploadedDocuments");
  if (compact) {
    return (
      <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-white p-1">
        {previewKind === "image" ? (
          <img
            src={preview.url}
            alt={fileName}
            className="max-h-full max-w-full rounded-sm bg-white object-contain"
          />
        ) : (
          <PdfFirstPageThumbnail url={preview.url} fileName={fileName} />
        )}
        {onClick && (
          <button
            type="button"
            aria-label={clickLabel || `${t("previewDocument")}: ${fileName}`}
            aria-haspopup="dialog"
            onClick={onClick}
            className="absolute inset-0 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
          />
        )}
      </div>
    );
  }

  const buttonClassName =
    "inline-flex h-8 w-8 items-center justify-center rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <div className="space-y-2">
      <div
        role="toolbar"
        aria-label={t("documentPreviewControls")}
        className="flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            aria-label={t("zoomOut")}
            title={t("zoomOut")}
            onClick={() =>
              updatePreviewControls((current) => ({
                zoom: stepPdfZoom(current.zoom, -1),
              }))
            }
            className={buttonClassName}
          >
            <ZoomOut className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className="min-w-16 text-center text-xs text-slate-600">
            {zoom == null ? t("fitWidth") : `${zoom}%`}
          </span>
          <button
            type="button"
            aria-label={t("zoomIn")}
            title={t("zoomIn")}
            onClick={() =>
              updatePreviewControls((current) => ({
                zoom: stepPdfZoom(current.zoom, 1),
              }))
            }
            className={buttonClassName}
          >
            <ZoomIn className="h-4 w-4" aria-hidden="true" />
          </button>
          {previewKind === "pdf" && (
            <div className="ml-2 flex items-center gap-1 border-l border-slate-200 pl-2">
              <button
                type="button"
                aria-label={t("previousPage")}
                title={t("previousPage")}
                disabled={page === 1}
                onClick={() =>
                  updatePreviewControls((current) => ({
                    page: stepPdfPage(current.page, -1, totalPages),
                  }))
                }
                className={buttonClassName}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <span className="min-w-16 text-center text-xs text-slate-600">
                {totalPages
                  ? t("pageNumberOf", { page, total: totalPages })
                  : t("pageNumber", { page })}
              </span>
              <button
                type="button"
                aria-label={t("nextPage")}
                title={t("nextPage")}
                disabled={totalPages > 0 && page >= totalPages}
                onClick={() =>
                  updatePreviewControls((current) => ({
                    page: stepPdfPage(current.page, 1, totalPages),
                  }))
                }
                className={buttonClassName}
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() =>
            updatePreviewControls((current) => ({
              expanded: !current.expanded,
            }))
          }
          className="inline-flex h-8 items-center gap-1 rounded border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
        >
          {expanded ? (
            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {expanded ? t("collapsePreview") : t("expandPreview")}
        </button>
      </div>
      <div
        className={`flex w-full items-center justify-center overflow-auto rounded border border-slate-200 bg-white ${
          expanded
            ? "h-[75vh] min-h-[320px] max-h-[900px]"
            : "h-[320px] sm:h-[360px]"
        }`}
      >
        {previewKind === "image" ? (
          <img
            src={preview.url}
            alt={fileName}
            className={
              zoom == null
                ? "max-h-full max-w-full object-contain"
                : "h-auto max-h-none max-w-none flex-none object-contain"
            }
            style={zoom == null ? undefined : { width: `${zoom}%` }}
          />
        ) : (
          <PdfPageCanvas
            url={preview.url}
            fileName={fileName}
            pageNumber={page}
            zoom={zoom}
            onPageCount={(pageCount) =>
              updatePreviewControls((current) => ({
                pdfPageCount: pageCount,
                page: Math.min(current.page, pageCount),
              }))
            }
          />
        )}
      </div>
    </div>
  );
}
