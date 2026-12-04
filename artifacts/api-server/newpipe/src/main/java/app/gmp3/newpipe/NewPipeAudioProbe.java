/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * This standalone helper links NewPipeExtractor, which is licensed under GPL-3.0-or-later.
 */
package app.gmp3.newpipe;

import org.schabi.newpipe.extractor.NewPipe;
import org.schabi.newpipe.extractor.StreamingService;
import org.schabi.newpipe.extractor.downloader.Downloader;
import org.schabi.newpipe.extractor.downloader.Request;
import org.schabi.newpipe.extractor.downloader.Response;
import org.schabi.newpipe.extractor.exceptions.ReCaptchaException;
import org.schabi.newpipe.extractor.stream.AudioStream;
import org.schabi.newpipe.extractor.stream.StreamExtractor;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;

public final class NewPipeAudioProbe {
    private static final String USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) "
                    + "Gecko/20100101 Firefox/153.0";
    private static final int MAX_RESPONSE_BYTES = 12 * 1024 * 1024;

    private NewPipeAudioProbe() {
    }

    public static void main(final String[] args) {
        if ((args.length != 1 && args.length != 2) || args[0].isBlank()) {
            System.err.println("A video URL is required.");
            System.exit(2);
        }

        try {
            final List<Cookie> cookies = args.length == 2
                    ? UrlConnectionDownloader.loadCookies(Path.of(args[1]))
                    : List.of();
            NewPipe.init(new UrlConnectionDownloader(cookies));
            final StreamingService service = NewPipe.getServiceByUrl(args[0]);
            final StreamExtractor extractor = service.getStreamExtractor(args[0]);
            extractor.fetchPage();

            final List<String> streams = new ArrayList<>();
            for (final AudioStream stream : extractor.getAudioStreams()) {
                if (!stream.isUrl() || stream.getContent().isBlank()) continue;
                final String format = stream.getFormat() == null
                        ? ""
                        : stream.getFormat().getSuffix();
                final String language = stream.getAudioLocale() == null
                        ? ""
                        : stream.getAudioLocale().toLanguageTag();
                final String trackType = stream.getAudioTrackType() == null
                        ? ""
                        : stream.getAudioTrackType().name();
                final String codec = stream.getCodec() == null ? "" : stream.getCodec();
                streams.add("{"
                        + "\"url\":" + quote(stream.getContent()) + ","
                        + "\"format\":" + quote(format) + ","
                        + "\"codec\":" + quote(codec) + ","
                        + "\"bitrate\":" + stream.getAverageBitrate() + ","
                        + "\"itag\":" + stream.getItag() + ","
                        + "\"language\":" + quote(language) + ","
                        + "\"trackType\":" + quote(trackType)
                        + "}");
            }
            System.out.print("{\"durationSeconds\":" + extractor.getLength()
                    + ",\"streams\":[" + String.join(",", streams) + "]}\n");
        } catch (final Exception error) {
            System.err.println("NewPipe extraction failed (" + error.getClass().getSimpleName() + ").");
            System.exit(1);
        }
    }

    private static String quote(final String value) {
        final StringBuilder result = new StringBuilder("\"");
        for (int i = 0; i < value.length(); i++) {
            final char character = value.charAt(i);
            switch (character) {
                case '"' -> result.append("\\\"");
                case '\\' -> result.append("\\\\");
                case '\b' -> result.append("\\b");
                case '\f' -> result.append("\\f");
                case '\n' -> result.append("\\n");
                case '\r' -> result.append("\\r");
                case '\t' -> result.append("\\t");
                default -> {
                    if (character < 0x20) {
                        result.append(String.format("\\u%04x", (int) character));
                    } else {
                        result.append(character);
                    }
                }
            }
        }
        return result.append('"').toString();
    }

    private static final class UrlConnectionDownloader extends Downloader {
        private final List<Cookie> cookies;

        private UrlConnectionDownloader(final List<Cookie> cookies) {
            this.cookies = cookies;
        }

        @Override
        public Response execute(final Request request)
                throws IOException, ReCaptchaException {
            final URL requestUrl = new URL(request.url());
            final HttpURLConnection connection =
                    (HttpURLConnection) requestUrl.openConnection();
            connection.setConnectTimeout(15_000);
            connection.setReadTimeout(20_000);
            connection.setInstanceFollowRedirects(true);
            connection.setRequestMethod(request.httpMethod());
            connection.setRequestProperty("User-Agent", USER_AGENT);
            connection.setRequestProperty("Accept-Encoding", "identity");

            boolean hasCookieHeader = false;
            for (final Map.Entry<String, List<String>> header : request.headers().entrySet()) {
                if (header.getKey().equalsIgnoreCase("cookie")) hasCookieHeader = true;
                for (final String value : header.getValue()) {
                    if (header.getKey().equalsIgnoreCase("user-agent")) {
                        connection.setRequestProperty("User-Agent", value);
                    } else {
                        connection.addRequestProperty(header.getKey(), value);
                    }
                }
            }
            if (!hasCookieHeader) {
                final String cookieHeader = cookieHeader(requestUrl, cookies);
                if (!cookieHeader.isEmpty()) connection.setRequestProperty("Cookie", cookieHeader);
            }

            final byte[] body = request.dataToSend();
            if (body != null && body.length > 0) {
                connection.setDoOutput(true);
                connection.getOutputStream().write(body);
            }

            try {
                final int status = connection.getResponseCode();
                final InputStream responseStream = status >= 400
                        ? connection.getErrorStream()
                        : connection.getInputStream();
                final String responseBody = responseStream == null ? "" : readLimited(responseStream);
                return new Response(
                        status, connection.getResponseMessage(), connection.getHeaderFields(),
                        responseBody, connection.getURL().toExternalForm()
                );
            } finally {
                connection.disconnect();
            }
        }

        private static String cookieHeader(final URL url, final List<Cookie> cookies) {
            final String host = url.getHost().toLowerCase();
            final String path = url.getPath().isEmpty() ? "/" : url.getPath();
            final boolean secure = url.getProtocol().equalsIgnoreCase("https");
            final long nowSeconds = System.currentTimeMillis() / 1000L;
            return cookies.stream()
                    .filter(cookie -> host.equals(cookie.domain())
                            || (cookie.includeSubdomains() && host.endsWith("." + cookie.domain())))
                    .filter(cookie -> path.startsWith(cookie.path()))
                    .filter(cookie -> !cookie.secure() || secure)
                    .filter(cookie -> cookie.expiresAt() == 0 || cookie.expiresAt() > nowSeconds)
                    .sorted(Comparator.comparingInt((Cookie cookie) -> cookie.path().length()).reversed())
                    .map(cookie -> cookie.name() + "=" + cookie.value())
                    .reduce((left, right) -> left + "; " + right)
                    .orElse("");
        }

        private static List<Cookie> loadCookies(final Path file) throws IOException {
            if (!Files.isRegularFile(file)) return List.of();
            final List<Cookie> result = new ArrayList<>();
            for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
                if (line.isBlank()) continue;
                if (line.startsWith("#HttpOnly_")) {
                    line = line.substring("#HttpOnly_".length());
                } else if (line.startsWith("#")) {
                    continue;
                }
                final String[] fields = line.split("\t", 7);
                if (fields.length != 7) continue;
                try {
                    final String domain = fields[0].replaceFirst("^\\.", "").toLowerCase();
                    final boolean includeSubdomains = fields[1].equalsIgnoreCase("TRUE");
                    final String path = fields[2].isBlank() ? "/" : fields[2];
                    final boolean secure = fields[3].equalsIgnoreCase("TRUE");
                    final long expiresAt = Long.parseLong(fields[4]);
                    final String name = fields[5].replaceAll("[\\r\\n;]", "");
                    final String value = fields[6].replaceAll("[\\r\\n;]", "");
                    if (!domain.isBlank() && !name.isBlank()) {
                        result.add(new Cookie(domain, includeSubdomains, path, secure, expiresAt, name, value));
                    }
                } catch (final NumberFormatException ignored) {
                    // Ignore malformed rows rather than interrupting extraction.
                }
            }
            return result;
        }

        private static String readLimited(final InputStream input) throws IOException {
            try (input; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                final byte[] buffer = new byte[8192];
                int total = 0;
                int count;
                while ((count = input.read(buffer)) != -1) {
                    total += count;
                    if (total > MAX_RESPONSE_BYTES) {
                        throw new IOException("Extractor response exceeded the safety limit.");
                    }
                    output.write(buffer, 0, count);
                }
                return output.toString(StandardCharsets.UTF_8);
            }
        }
    }

    private record Cookie(String domain, boolean includeSubdomains, String path,
                         boolean secure, long expiresAt, String name, String value) {
    }
}
