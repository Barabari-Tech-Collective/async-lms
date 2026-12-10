export interface PdfRequester {
  post: (
    url: string,
    data?: unknown,
    config?: { responseType?: 'blob'; timeout?: number }
  ) => Promise<{
    data: unknown;
    headers?: Record<string, string | undefined>;
  }>;
}

export interface ExportResumePdfOptions {
  endpoint: string;
  fallbackFilename: string;
  timeoutMs?: number;
}

export function extractFilenameFromDisposition(
  headerValue: string | undefined | null,
  fallbackFilename: string
): string {
  if (typeof headerValue === 'string') {
    const match = /filename\*?=(?:UTF-8''|")?([^";\r\n"]+)/i.exec(headerValue);
    if (match?.[1]) {
      let decoded = match[1].trim();
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // use trimmed raw string if percent-encoding is invalid
      }
      const cleaned = decoded.replace(/[/\\?%*:|"<>]/g, '_');
      if (cleaned) return cleaned;
    }
  }
  return fallbackFilename;
}

export async function extractPdfErrorMessage(err: unknown): Promise<string> {
  const axiosErr = err as {
    code?: string;
    message?: string;
    response?: { status?: number; data?: unknown };
  };
  const status = axiosErr?.response?.status;
  const data = axiosErr?.response?.data;

  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    try {
      const text = await data.text();
      const parsed = JSON.parse(text) as { message?: unknown };
      if (typeof parsed?.message === 'string' && parsed.message.trim()) {
        return parsed.message;
      }
    } catch {
      // fall through to status-based message
    }
  } else if (
    data &&
    typeof data === 'object' &&
    'message' in data &&
    typeof (data as { message?: unknown }).message === 'string'
  ) {
    const msg = (data as { message: string }).message;
    if (msg.trim()) return msg;
  }

  if (status === 503) return 'PDF service is busy. Please try again in a few seconds.';
  if (status === 504) return 'PDF generation timed out. Please try again.';
  if (status === 429) return 'Too many PDF export requests. Please wait a minute and try again.';
  if (axiosErr?.code === 'ECONNABORTED') return 'PDF download timed out. Please try again.';
  return axiosErr?.message || 'Please try again.';
}

export async function downloadServerResumePdf(
  requester: PdfRequester,
  { endpoint, fallbackFilename, timeoutMs = 30000 }: ExportResumePdfOptions
): Promise<string> {
  const res = await requester.post(endpoint, null, {
    responseType: 'blob',
    timeout: timeoutMs,
  });

  const blob =
    res.data instanceof Blob
      ? res.data
      : new Blob([res.data as BlobPart], { type: 'application/pdf' });

  if (!blob || blob.size === 0) {
    throw new Error('Server returned an empty PDF document.');
  }

  const filename = extractFilenameFromDisposition(
    res.headers?.['content-disposition'],
    fallbackFilename
  );

  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.style.display = 'none';
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(blobUrl);
  }, 3000);

  return filename;
}
