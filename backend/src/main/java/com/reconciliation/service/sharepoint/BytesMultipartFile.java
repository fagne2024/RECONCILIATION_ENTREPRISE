package com.reconciliation.service.sharepoint;

import org.springframework.web.multipart.MultipartFile;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;

/** Fichier en mémoire passé aux services d'import qui attendent un {@link MultipartFile}. */
final class BytesMultipartFile implements MultipartFile {

    private final String filename;
    private final byte[] content;

    BytesMultipartFile(String filename, byte[] content) {
        this.filename = filename;
        this.content = content == null ? new byte[0] : content;
    }

    @Override public String getName() { return "file"; }
    @Override public String getOriginalFilename() { return filename; }
    @Override public String getContentType() { return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"; }
    @Override public boolean isEmpty() { return content.length == 0; }
    @Override public long getSize() { return content.length; }
    @Override public byte[] getBytes() { return content.clone(); }
    @Override public InputStream getInputStream() { return new ByteArrayInputStream(content); }
    @Override public void transferTo(File dest) throws IOException { Files.write(dest.toPath(), content); }
}
