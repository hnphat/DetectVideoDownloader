# DetectVideoDownloader

Ứng dụng Desktop (Windows) tích hợp trình duyệt web và trình bắt luồng video tự động (`.m3u8` / HLS, `.mp4`, `.webm`), hiển thị nút tải nổi ngay trên trang web, liệt kê link bắt được ở bảng bên ngoài và tải về giữ nguyên chuẩn chất lượng gốc bằng `ffmpeg -c copy` (không nén lại).

## Tính năng chính
- **Trình duyệt nhúng đa tab** (`BrowserView` với `contextIsolation`, `sandbox`, bảo mật cô lập trang web bên thứ 3).
- **Bắt luồng đa tầng:**
  - Network sniffer bắt theo cả đuôi URL (`.m3u8`, `.mp4`, `.webm`, `.mov`, `.mkv`) lẫn HTTP `Content-Type` header (`application/vnd.apple.mpegurl`, `application/x-mpegurl`, `video/mp4`, ...).
  - DOM inspector quét thẻ `<video>`, `<iframe>`, độ phân giải thực tế (`videoWidth × videoHeight`), ánh xạ `blob:` MediaSource sang playlist mạng.
  - Lưu kèm `Referer`, `Origin`, `User-Agent`, `Cookie` gốc của phiên duyệt để tải segment ổn định.
- **M3U8 Parser:** Phân tích Master Playlist đa độ phân giải, track âm thanh riêng (`#EXT-X-MEDIA`), fMP4 (`#EXT-X-MAP`), `#EXT-X-DISCONTINUITY`, nhận diện `LIVE` (không có `#EXT-X-ENDLIST`), tự gắn nhãn **"Đang xem"** khớp với độ phân giải đang phát.
- **Nút tải nổi & Panel bên ngoài:**
  - Nút nổi (closed Shadow DOM) hiện ở góc dưới bên phải trang web khi bắt được luồng.
  - Sidebar bên phải hiển thị đầy đủ link `.m3u8`/video, hỗ trợ copy link, chọn mức chất lượng, dán link `.m3u8` thủ công.
- **Trình quản lý tải xuống:** Tải song song có giới hạn (1–12 luồng), retry tự động, Pause/Resume/Cancel, ghép bằng `ffmpeg -c copy` sang `.mp4` (tự fallback `.mkv` nếu codec không tương thích MP4), hỗ trợ ghi luồng `LIVE`.

## Phạm vi tuân thủ
Ứng dụng **chỉ hỗ trợ bắt và tải các luồng video không mã hóa DRM** mà người dùng có quyền tải về/lưu trữ. Các luồng được bảo vệ DRM (`Widevine`, `FairPlay`, `PlayReady`, `SAMPLE-AES`) hoặc mã hóa khóa (`#EXT-X-KEY` khác `NONE`) sẽ được gắn nhãn cảnh báo và khóa nút tải.

## Cài đặt & Chạy

```bash
npm install
npm test        # Chạy unit test cho M3U8 parser
npm run build   # Build renderer (Vite) và Electron main process (TypeScript)
npm run dev     # Chạy chế độ phát triển
npm start       # Build và mở ứng dụng
npm run dist    # Đóng gói installer Windows (.exe) trong thư mục release/
```

> Lưu ý: Dự án tương thích với **Node.js 16+** (`vite@4`, `electron@28`, `tailwindcss@3`).
