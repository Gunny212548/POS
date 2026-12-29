# Smart TCP-to-USB/LAN ESC/POS Print Bridge with Automatic Thai Raster Rendering.
#
# Why: Many 80mm POS-80 / Xprinter thermal printers ship with Chinese-only ROM fonts (no Thai TIS-620).
# This bridge listens on TCP (default 127.0.0.1:9100), parses incoming ESC/POS jobs from @pos/hub,
# renders Thai/Unicode text into crisp 1-bit monochrome GS v 0 raster bitmaps using Windows fonts,
# preserves native QR codes (GS ( k), cash drawer kick (ESC p), and auto-cut (GS V), and sends the
# result to a Windows USB printer (default 'POS-80') OR forwards it to a LAN printer (-TargetHost).
#
# Usage:
#   Run bridge for local hub (127.0.0.1:9100 -> Windows USB printer POS-80):
#     powershell -ExecutionPolicy Bypass -File scripts/usb-print-bridge.ps1
#   Run bridge for Docker (host.docker.internal:9100 -> POS-80):
#     powershell -ExecutionPolicy Bypass -File scripts/usb-print-bridge.ps1 -BindAddress 0.0.0.0
#   Run bridge forwarding to an Ethernet LAN printer (with Thai raster conversion):
#     powershell -ExecutionPolicy Bypass -File scripts/usb-print-bridge.ps1 -TargetHost 192.168.2.200
#   Send a quick Thai + QR test receipt:
#     powershell -ExecutionPolicy Bypass -File scripts/usb-print-bridge.ps1 -TestPrint
#   Send a raw ESC/POS .bin file (converted to Thai raster unless -RawPassthrough):
#     powershell -ExecutionPolicy Bypass -File scripts/usb-print-bridge.ps1 -SendFile path\to\bill.bin
param(
  [string]$PrinterName = 'POS-80',
  [string]$TargetHost = '',
  [ValidateRange(1, 65535)]
  [int]$TargetPort = 9100,
  [string]$BindAddress = '127.0.0.1',
  [string[]]$AllowedClientIps = @('127.0.0.1', '::1'),
  [ValidateRange(1, 65535)]
  [int]$Port = 9100,
  [ValidateRange(256, 832)]
  [int]$WidthPx = 576,
  [ValidateRange(14, 48)]
  [int]$FontSize = 30,
  [string]$FontName = 'Tahoma',
  [switch]$RawPassthrough,
  [string]$SendFile = '',
  [switch]$TestPrint
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

if (-not ('PosBridgeEngine' -as [type])) {
  Add-Type -ReferencedAssemblies @('System.Drawing') -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

public static class PosBridgeEngine {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)]
    private static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)]
    private static extern int StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

    public static int SendToWindowsPrinter(string printerName, byte[] data, string docName) {
        if (data == null || data.Length == 0) return 0;
        IntPtr hPrinter = IntPtr.Zero;
        IntPtr unmanagedBytes = IntPtr.Zero;
        bool docStarted = false;
        bool pageStarted = false;
        try {
            if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "OpenPrinter failed for '" + printerName + "'");
            }
            var di = new DOCINFOA {
                pDocName = string.IsNullOrEmpty(docName) ? "POS Receipt" : docName,
                pOutputFile = null,
                pDataType = "RAW"
            };
            if (StartDocPrinter(hPrinter, 1, di) <= 0) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "StartDocPrinter failed");
            }
            docStarted = true;
            if (!StartPagePrinter(hPrinter)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "StartPagePrinter failed");
            }
            pageStarted = true;
            unmanagedBytes = Marshal.AllocCoTaskMem(data.Length);
            Marshal.Copy(data, 0, unmanagedBytes, data.Length);
            int written;
            if (!WritePrinter(hPrinter, unmanagedBytes, data.Length, out written)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "WritePrinter failed");
            }
            return written;
        } finally {
            if (unmanagedBytes != IntPtr.Zero) Marshal.FreeCoTaskMem(unmanagedBytes);
            if (pageStarted) EndPagePrinter(hPrinter);
            if (docStarted) EndDocPrinter(hPrinter);
            if (hPrinter != IntPtr.Zero) ClosePrinter(hPrinter);
        }
    }

    public static int SendToTcpPrinter(string host, int port, byte[] data, int timeoutMs) {
        if (data == null || data.Length == 0) return 0;
        using (var client = new TcpClient()) {
            var ar = client.BeginConnect(host, port, null, null);
            if (!ar.AsyncWaitHandle.WaitOne(timeoutMs, false)) {
                throw new TimeoutException("Timeout connecting to " + host + ":" + port);
            }
            client.EndConnect(ar);
            client.SendTimeout = timeoutMs;
            using (var stream = client.GetStream()) {
                stream.Write(data, 0, data.Length);
                stream.Flush();
            }
            return data.Length;
        }
    }

    private sealed class TextLine {
        public string Text;
        public int Align;   // 0=left, 1=center, 2=right
        public bool Bold;
        public int ScaleW;
        public int ScaleH;
    }

    private static readonly Regex TwoColRegex = new Regex(@"^(\s*\S.*?)\s{2,}(\S.*)$", RegexOptions.Compiled);
    private static readonly Regex DashSepRegex = new Regex(@"^-{8,}$", RegexOptions.Compiled);
    private static readonly Regex EqSepRegex = new Regex(@"^={8,}$", RegexOptions.Compiled);

    private static void FlushLines(List<TextLine> lines, List<byte> output, int widthPx, int baseFontPx, string fontName) {
        if (lines.Count == 0) return;
        float scale = widthPx / 576.0f;
        int padX = Math.Max(4, (int)Math.Round(8 * scale));
        int contentW = widthPx - (padX * 2);

        // Measure total height first
        int totalH = 8;
        var rowHeights = new int[lines.Count];
        var fontSizes = new float[lines.Count];
        var fontBolds = new bool[lines.Count];
        var sepKinds = new int[lines.Count]; // 0=text, 1=dash, 2=solid

        using (var measureBmp = new Bitmap(1, 1))
        using (var mg = Graphics.FromImage(measureBmp)) {
            mg.TextRenderingHint = TextRenderingHint.SingleBitPerPixelGridFit;
            for (int i = 0; i < lines.Count; i++) {
                var ln = lines[i];
                string trimmed = ln.Text.Trim();
                if (DashSepRegex.IsMatch(trimmed)) {
                    sepKinds[i] = 1;
                    rowHeights[i] = (int)Math.Ceiling(20 * scale);
                    totalH += rowHeights[i];
                    continue;
                }
                if (EqSepRegex.IsMatch(trimmed)) {
                    sepKinds[i] = 2;
                    rowHeights[i] = (int)Math.Ceiling(20 * scale);
                    totalH += rowHeights[i];
                    continue;
                }

                float sz = baseFontPx * scale;
                bool bold = ln.Bold;
                if (ln.ScaleW >= 2) {
                    sz = (baseFontPx * 1.65f) * scale;
                    bold = true;
                } else if (ln.ScaleH >= 2) {
                    sz = (baseFontPx * 1.35f) * scale;
                    bold = true;
                } else if (bold) {
                    sz = (baseFontPx + 2f) * scale;
                }
                fontSizes[i] = sz;
                fontBolds[i] = bold;

                int baseLineH = (int)Math.Ceiling(sz * 1.55f);
                if (string.IsNullOrEmpty(trimmed)) {
                    rowHeights[i] = Math.Max(8, baseLineH / 2);
                    totalH += rowHeights[i];
                    continue;
                }

                var style = bold ? FontStyle.Bold : FontStyle.Regular;
                Match m = ln.Align == 0 ? TwoColRegex.Match(ln.Text) : Match.Empty;
                if (m.Success) {
                    // Auto-shrink slightly only if left + right would overlap
                    float fitSz = sz;
                    while (fitSz > 16f) {
                        using (var tf = new Font(fontName, fitSz, style, GraphicsUnit.Pixel)) {
                            float lw = mg.MeasureString(m.Groups[1].Value, tf).Width;
                            float rw = mg.MeasureString(m.Groups[2].Value, tf).Width;
                            if (lw + rw + 10f <= contentW) break;
                        }
                        fitSz -= 2f;
                    }
                    fontSizes[i] = fitSz;
                    rowHeights[i] = (int)Math.Ceiling(fitSz * 1.55f);
                } else {
                    using (var f = new Font(fontName, sz, style, GraphicsUnit.Pixel)) {
                        SizeF measured = mg.MeasureString(ln.Text, f, contentW);
                        int h = Math.Max(baseLineH, (int)Math.Ceiling(measured.Height) + 6);
                        rowHeights[i] = h;
                    }
                }
                totalH += rowHeights[i];
            }
        }
        totalH += 8;

        using (var bmp = new Bitmap(widthPx, totalH, PixelFormat.Format24bppRgb)) {
            using (var g = Graphics.FromImage(bmp)) {
                g.Clear(Color.White);
                g.TextRenderingHint = TextRenderingHint.SingleBitPerPixelGridFit;

                var sfLeft = new StringFormat { Alignment = StringAlignment.Near };
                var sfCenter = new StringFormat { Alignment = StringAlignment.Center };
                var sfRight = new StringFormat { Alignment = StringAlignment.Far };

                using (var dashPen = new Pen(Color.Black, 2f))
                using (var solidPen = new Pen(Color.Black, 3f)) {
                    dashPen.DashStyle = DashStyle.Dash;
                    int curY = 8;
                    for (int i = 0; i < lines.Count; i++) {
                        var ln = lines[i];
                        int rh = rowHeights[i];
                        if (sepKinds[i] == 1) {
                            int ly = curY + (rh / 2);
                            g.DrawLine(dashPen, padX, ly, widthPx - padX, ly);
                            curY += rh;
                            continue;
                        }
                        if (sepKinds[i] == 2) {
                            int ly = curY + (rh / 2);
                            g.DrawLine(solidPen, padX, ly, widthPx - padX, ly);
                            curY += rh;
                            continue;
                        }
                        if (string.IsNullOrEmpty(ln.Text.Trim())) {
                            curY += rh;
                            continue;
                        }

                        var style = fontBolds[i] ? FontStyle.Bold : FontStyle.Regular;
                        using (var f = new Font(fontName, fontSizes[i], style, GraphicsUnit.Pixel)) {
                            var rect = new RectangleF(padX, curY, contentW, rh + 8);
                            Match m = ln.Align == 0 ? TwoColRegex.Match(ln.Text) : Match.Empty;
                            if (m.Success) {
                                g.DrawString(m.Groups[1].Value, f, Brushes.Black, rect, sfLeft);
                                g.DrawString(m.Groups[2].Value, f, Brushes.Black, rect, sfRight);
                            } else {
                                var sf = ln.Align == 1 ? sfCenter : (ln.Align == 2 ? sfRight : sfLeft);
                                g.DrawString(ln.Text, f, Brushes.Black, rect, sf);
                            }
                        }
                        curY += rh;
                    }
                }
            }

            AppendBitmapAsEscPos(bmp, output, 128);
        }

        lines.Clear();
    }

    private static void AppendBitmapAsEscPos(Bitmap bmp, List<byte> outBytes, int sliceHeight) {
        int width = bmp.Width;
        int height = bmp.Height;
        int widthBytes = (width + 7) / 8;
        var rect = new Rectangle(0, 0, width, height);
        BitmapData data = bmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try {
            int stride = Math.Abs(data.Stride);
            byte[] pixels = new byte[stride * height];
            Marshal.Copy(data.Scan0, pixels, 0, pixels.Length);

            // Center raster block
            outBytes.AddRange(new byte[] { 0x1B, 0x61, 0x01 });

            for (int y0 = 0; y0 < height; y0 += sliceHeight) {
                int h = Math.Min(sliceHeight, height - y0);
                outBytes.AddRange(new byte[] {
                    0x1D, 0x76, 0x30, 0x00,
                    (byte)(widthBytes & 0xFF), (byte)((widthBytes >> 8) & 0xFF),
                    (byte)(h & 0xFF), (byte)((h >> 8) & 0xFF)
                });
                for (int dy = 0; dy < h; dy++) {
                    int rowOffset = (y0 + dy) * stride;
                    for (int bx = 0; bx < widthBytes; bx++) {
                        byte b = 0;
                        int xBase = bx * 8;
                        for (int bit = 0; bit < 8; bit++) {
                            int x = xBase + bit;
                            if (x < width) {
                                int p = rowOffset + x * 3;
                                int lum = (pixels[p + 2] + pixels[p + 1] + pixels[p]) / 3;
                                if (lum < 160) b |= (byte)(1 << (7 - bit));
                            }
                        }
                        outBytes.Add(b);
                    }
                }
            }
        } finally {
            bmp.UnlockBits(data);
        }
    }

    public static byte[] ConvertEscPosToThaiRaster(byte[] input, int widthPx, int baseFontPx, string fontName) {
        var output = new List<byte>(input.Length * 4 + 256);
        var pendingLines = new List<TextLine>();
        var curText = new StringBuilder();

        int align = 0;
        bool bold = false;
        int scaleW = 1;
        int scaleH = 1;

        Action commitLineIfText = () => {
            if (curText.Length > 0) {
                pendingLines.Add(new TextLine {
                    Text = curText.ToString(),
                    Align = align,
                    Bold = bold,
                    ScaleW = scaleW,
                    ScaleH = scaleH
                });
                curText.Length = 0;
            }
        };

        int i = 0;
        int n = input.Length;
        while (i < n) {
            byte b = input[i];

            // ESC (0x1B)
            if (b == 0x1B && i + 1 < n) {
                byte cmd = input[i + 1];
                if (cmd == 0x40) { // ESC @ init
                    commitLineIfText();
                    FlushLines(pendingLines, output, widthPx, baseFontPx, fontName);
                    output.Add(0x1B);
                    output.Add(0x40);
                    align = 0;
                    bold = false;
                    scaleW = 1;
                    scaleH = 1;
                    i += 2;
                    continue;
                }
                if (cmd == 0x74 && i + 2 < n) { // ESC t n (codepage)
                    i += 3;
                    continue;
                }
                if (cmd == 0x61 && i + 2 < n) { // ESC a n (align)
                    align = input[i + 2] % 3;
                    i += 3;
                    continue;
                }
                if (cmd == 0x45 && i + 2 < n) { // ESC E n (bold)
                    bold = (input[i + 2] & 1) != 0;
                    i += 3;
                    continue;
                }
                if (cmd == 0x64 && i + 2 < n) { // ESC d n (feed n lines)
                    commitLineIfText();
                    FlushLines(pendingLines, output, widthPx, baseFontPx, fontName);
                    output.Add(0x1B);
                    output.Add(0x64);
                    output.Add(input[i + 2]);
                    i += 3;
                    continue;
                }
                if (cmd == 0x70 && i + 4 < n) { // ESC p m t1 t2 (cash drawer kick)
                    commitLineIfText();
                    FlushLines(pendingLines, output, widthPx, baseFontPx, fontName);
                    for (int k = 0; k < 5; k++) output.Add(input[i + k]);
                    i += 5;
                    continue;
                }
                // Skip unknown 2-byte ESC command safely
                i += 2;
                continue;
            }

            // FS (0x1C)
            if (b == 0x1C && i + 1 < n) {
                i += 2;
                continue;
            }

            // GS (0x1D)
            if (b == 0x1D && i + 1 < n) {
                byte cmd = input[i + 1];
                if (cmd == 0x21 && i + 2 < n) { // GS ! n (character size)
                    byte sz = input[i + 2];
                    scaleW = ((sz >> 4) & 0x07) + 1;
                    scaleH = (sz & 0x07) + 1;
                    i += 3;
                    continue;
                }
                if (cmd == 0x56 && i + 2 < n) { // GS V m [n] (cut)
                    commitLineIfText();
                    FlushLines(pendingLines, output, widthPx, baseFontPx, fontName);
                    byte m = input[i + 2];
                    int len = ((m == 65 || m == 66) && i + 3 < n) ? 4 : 3;
                    for (int k = 0; k < len; k++) output.Add(input[i + k]);
                    i += len;
                    continue;
                }
                if (cmd == 0x28 && i + 4 < n && input[i + 2] == 0x50) { // GS ( P pL pH <fontSize> <wLo> <wHi> <flags> (POS Bridge directive)
                    int pLen = input[i + 3] | (input[i + 4] << 8);
                    if (pLen >= 4 && i + 5 + pLen <= n) {
                        int reqFont = input[i + 5];
                        int reqWidth = input[i + 6] | (input[i + 7] << 8);
                        if (reqFont >= 14 && reqFont <= 48) baseFontPx = reqFont;
                        if (reqWidth >= 256 && reqWidth <= 832) widthPx = reqWidth;
                    }
                    i += Math.Min(n - i, 5 + pLen);
                    continue;
                }
                if (cmd == 0x28 && i + 4 < n && input[i + 2] == 0x6B) { // GS ( k pL pH ... (QR code)
                    commitLineIfText();
                    FlushLines(pendingLines, output, widthPx, baseFontPx, fontName);
                    int pLen = input[i + 3] | (input[i + 4] << 8);
                    int totalCmd = Math.Min(n - i, 5 + pLen);
                    output.AddRange(new byte[] { 0x1B, 0x61, (byte)align });
                    for (int k = 0; k < totalCmd; k++) output.Add(input[i + k]);
                    i += totalCmd;
                    continue;
                }
                if (cmd == 0x76 && i + 7 < n && input[i + 2] == 0x30) { // GS v 0 m xL xH yL yH data (existing raster)
                    commitLineIfText();
                    FlushLines(pendingLines, output, widthPx, baseFontPx, fontName);
                    int xBytes = input[i + 4] | (input[i + 5] << 8);
                    int yDots = input[i + 6] | (input[i + 7] << 8);
                    int totalCmd = Math.Min(n - i, 8 + (xBytes * yDots));
                    for (int k = 0; k < totalCmd; k++) output.Add(input[i + k]);
                    i += totalCmd;
                    continue;
                }
                i += 2;
                continue;
            }

            if (b == 0x0D) { // CR
                i++;
                continue;
            }
            if (b == 0x0A) { // LF
                pendingLines.Add(new TextLine {
                    Text = curText.ToString(),
                    Align = align,
                    Bold = bold,
                    ScaleW = scaleW,
                    ScaleH = scaleH
                });
                curText.Length = 0;
                i++;
                continue;
            }

            // Decode ASCII or TIS-620 Thai byte (0xA1..0xFB -> U+0E01..U+0E5B)
            if (b >= 0x20 && b < 0x7F) {
                curText.Append((char)b);
            } else if (b >= 0xA1 && b <= 0xFB) {
                curText.Append((char)(b - 0xA1 + 0x0E01));
            }
            i++;
        }

        commitLineIfText();
        FlushLines(pendingLines, output, widthPx, baseFontPx, fontName);
        return output.ToArray();
    }
}
"@
}

function Send-PosJob([byte[]]$RawBytes, [string]$DocName) {
  $payload = if ($RawPassthrough) {
    $RawBytes
  } else {
    [PosBridgeEngine]::ConvertEscPosToThaiRaster($RawBytes, $WidthPx, $FontSize, $FontName)
  }

  if ($TargetHost.Trim()) {
    $written = [PosBridgeEngine]::SendToTcpPrinter($TargetHost.Trim(), $TargetPort, $payload, 5000)
    return @{ Written = $written; Target = "${TargetHost}:${TargetPort}" }
  } else {
    $written = [PosBridgeEngine]::SendToWindowsPrinter($PrinterName, $payload, $DocName)
    return @{ Written = $written; Target = $PrinterName }
  }
}

function ConvertTo-Tis620Bytes([string]$Text) {
  $list = New-Object System.Collections.Generic.List[byte]
  foreach ($ch in $Text.ToCharArray()) {
    $cp = [int][char]$ch
    if ($cp -lt 0x20 -or $cp -eq 0x7F) { $list.Add([byte]0x20) }
    elseif ($cp -lt 0x80) { $list.Add([byte]$cp) }
    elseif ($cp -ge 0x0E01 -and $cp -le 0x0E5B) { $list.Add([byte]($cp - 0x0E01 + 0xA1)) }
    else { $list.Add([byte]0x3F) }
  }
  return $list.ToArray()
}

function New-EscPosTestBytes {
  $buf = New-Object System.Collections.Generic.List[byte]
  $add = { param([byte[]]$Bytes) foreach ($b in $Bytes) { $buf.Add($b) } }
  $addLine = { param([string]$Line) & $add (ConvertTo-Tis620Bytes $Line); $buf.Add([byte]0x0A) }

  & $add ([byte[]]@(0x1B, 0x40, 0x1B, 0x74, 0x15))
  & $add ([byte[]]@(0x1B, 0x61, 0x01, 0x1B, 0x45, 0x01, 0x1D, 0x21, 0x11))
  & $addLine 'POS TEST'
  & $add ([byte[]]@(0x1D, 0x21, 0x00, 0x1B, 0x45, 0x00))
  & $addLine '------------------------------------------------'
  $thaiLine = ([char]0x0E17) + ([char]0x0E14) + ([char]0x0E2A) + ([char]0x0E2D) + ([char]0x0E1A) +
              ([char]0x0E1E) + ([char]0x0E34) + ([char]0x0E21) + ([char]0x0E1E) + ([char]0x0E4C) +
              ([char]0x0E20) + ([char]0x0E32) + ([char]0x0E29) + ([char]0x0E32) + ([char]0x0E44) +
              ([char]0x0E17) + ([char]0x0E22) + ' ' +
              ([char]0x0E01) + ([char]0x0E02) + ([char]0x0E04) + ([char]0x0E07) + ' ' +
              ([char]0x0E3F) + '123.45'
  & $addLine $thaiLine
  & $addLine '------------------------------------------------'

  $qrPayload = [System.Text.Encoding]::UTF8.GetBytes('POS-PRINTER-OK')
  $storeLen = $qrPayload.Length + 3
  & $add ([byte[]]@(0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00))
  & $add ([byte[]]@(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, 0x05))
  & $add ([byte[]]@(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, 0x31))
  & $add ([byte[]]@(0x1D, 0x28, 0x6B, [byte]($storeLen -band 0xFF), [byte](($storeLen -shr 8) -band 0xFF), 0x31, 0x50, 0x30))
  & $add $qrPayload
  & $add ([byte[]]@(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30))

  & $add ([byte[]]@(0x1B, 0x64, 0x04, 0x1D, 0x56, 0x42, 0x00))
  return $buf.ToArray()
}

if (-not $TargetHost.Trim()) {
  $printer = Get-Printer -Name $PrinterName -ErrorAction SilentlyContinue
  if (-not $printer) {
    throw "Windows printer '$PrinterName' not found. Run Get-Printer to check available names."
  }
}

$modeLabel = if ($RawPassthrough) { 'RAW passthrough' } else { "Thai Raster (${WidthPx}px, $FontName ${FontSize}px)" }

if ($SendFile) {
  if (-not (Test-Path -LiteralPath $SendFile)) {
    throw "File not found: $SendFile"
  }
  $raw = [System.IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $SendFile))
  $res = Send-PosJob -RawBytes $raw -DocName 'POS File Print'
  Write-Host "[USB Bridge] Sent $($res.Written) bytes ($modeLabel) from '$SendFile' -> $($res.Target)."
  exit 0
}

if ($TestPrint) {
  $raw = New-EscPosTestBytes
  $res = Send-PosJob -RawBytes $raw -DocName 'POS-80 Thai Test Print'
  Write-Host "[USB Bridge] Sent test receipt ($($res.Written) bytes, $modeLabel) -> $($res.Target)."
  exit 0
}

$targetDesc = if ($TargetHost.Trim()) { "LAN ${TargetHost}:${TargetPort}" } else { "Windows printer '$PrinterName' (port $($printer.PortName))" }
$ip = [System.Net.IPAddress]::Parse($BindAddress)
if ($BindAddress -ne '127.0.0.1' -and $BindAddress -ne '::1') {
  Write-Warning "[USB Bridge] Binding to non-loopback address $BindAddress. Only AllowedClientIps ($($AllowedClientIps -join ', ')) are permitted to submit print jobs."
}
$allowedSet = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($cip in $AllowedClientIps) {
  if ($cip -and $cip.Trim()) { [void]$allowedSet.Add($cip.Trim()) }
}
$listener = New-Object System.Net.Sockets.TcpListener($ip, $Port)
$listener.Start()
Write-Host "[USB Bridge] Listening on ${BindAddress}:${Port} -> $targetDesc [$modeLabel]"
Write-Host '[USB Bridge] Press Ctrl+C to stop.'

$maxJobBytes = 4 * 1024 * 1024
$buffer = New-Object byte[] 16384

try {
  while ($true) {
    if (-not $listener.Pending()) {
      Start-Sleep -Milliseconds 50
      continue
    }
    $client = $listener.AcceptTcpClient()
    $remote = $client.Client.RemoteEndPoint
    try {
      $remoteIp = ([System.Net.IPEndPoint]$remote).Address.ToString() -replace '^::ffff:', ''
      if ($allowedSet.Count -gt 0 -and -not $allowedSet.Contains($remoteIp)) {
        Write-Warning "[USB Bridge] Rejected unauthorized print client from $remoteIp"
        continue
      }
      $client.ReceiveTimeout = 4000
      $stream = $client.GetStream()
      $ms = New-Object System.IO.MemoryStream
      try {
        while ($true) {
          $read = $stream.Read($buffer, 0, $buffer.Length)
          if ($read -le 0) { break }
          if (($ms.Length + $read) -gt $maxJobBytes) {
            throw "Print job exceeded max size ($maxJobBytes bytes)"
          }
          $ms.Write($buffer, 0, $read)
        }
        $jobBytes = $ms.ToArray()
      } finally {
        $ms.Dispose()
      }

      if ($jobBytes.Length -gt 0) {
        $res = Send-PosJob -RawBytes $jobBytes -DocName 'POS Receipt'
        $ts = Get-Date -Format 'HH:mm:ss'
        Write-Host "[$ts] Printed $($jobBytes.Length)B -> $($res.Written)B ($modeLabel) from $remote -> $($res.Target)"
      }
    } catch {
      $ts = Get-Date -Format 'HH:mm:ss'
      Write-Warning "[$ts] Error handling job from ${remote}: $($_.Exception.Message)"
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
  Write-Host '[USB Bridge] Stopped.'
}
