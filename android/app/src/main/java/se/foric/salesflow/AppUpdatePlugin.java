package se.foric.salesflow;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Uppdatering av appen direkt från appen. Webbdelen (index.html, script.js ...) hämtas från
 * GitHub Pages och uppdateras av sig själv. Den här pluginen gäller själva Android-skalet:
 * den läser installerad version, hämtar nya salesflow.apk från appens egen GitHub-release
 * och startar Androids installationsfönster. Androids installerare godkänner bara en fil
 * som är signerad med samma nyckel som den installerade appen.
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
    // Bara filer från appens egna releaser får hämtas.
    private static final String TILLATEN_URL = "https://github.com/pekkusa-cyber/SalesFlow/releases/download/";
    private volatile boolean hamtar = false;

    private boolean kanInstallera() {
        return Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls();
    }

    private static long kodAv(PackageInfo pi) {
        return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
    }

    private File apkFil() {
        File dir = new File(getContext().getCacheDir(), "updates");
        dir.mkdirs();
        return new File(dir, "salesflow.apk");
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        try {
            PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject r = new JSObject();
            r.put("versionCode", kodAv(pi));
            r.put("versionName", pi.versionName);
            r.put("kanInstallera", kanInstallera());
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Kunde inte läsa appversionen");
        }
    }

    @PluginMethod
    public void download(final PluginCall call) {
        final String url = call.getString("url");
        if (url == null || !url.startsWith(TILLATEN_URL)) {
            call.reject("Ogiltig adress");
            return;
        }
        if (hamtar) {
            call.reject("Hämtningen pågår redan");
            return;
        }
        hamtar = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection c = null;
                try {
                    File ut = apkFil();
                    File tmp = new File(ut.getParentFile(), "salesflow.apk.part");
                    c = (HttpURLConnection) new URL(url).openConnection();
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(30000);
                    c.setInstanceFollowRedirects(true);
                    int kod = c.getResponseCode();
                    if (kod != 200) throw new Exception("Servern svarade " + kod);
                    long total = c.getContentLengthLong();
                    long last = 0;
                    int senast = -1;
                    InputStream in = c.getInputStream();
                    FileOutputStream os = new FileOutputStream(tmp);
                    try {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            os.write(buf, 0, n);
                            last += n;
                            if (total > 0) {
                                int pct = (int) (last * 100 / total);
                                if (pct != senast) {
                                    senast = pct;
                                    JSObject p = new JSObject();
                                    p.put("pct", pct);
                                    notifyListeners("progress", p);
                                }
                            }
                        }
                    } finally {
                        os.close();
                        in.close();
                    }
                    if (tmp.length() < 1000000) throw new Exception("Filen är för liten");
                    PackageInfo nytt = getContext().getPackageManager().getPackageArchiveInfo(tmp.getAbsolutePath(), 0);
                    if (nytt == null || !getContext().getPackageName().equals(nytt.packageName)) {
                        tmp.delete();
                        throw new Exception("Filen är inte SalesFlow");
                    }
                    if (ut.exists()) ut.delete();
                    if (!tmp.renameTo(ut)) throw new Exception("Kunde inte spara filen");
                    JSObject r = new JSObject();
                    r.put("storlek", ut.length());
                    r.put("versionCode", kodAv(nytt));
                    call.resolve(r);
                } catch (Exception e) {
                    call.reject(e.getMessage() != null ? e.getMessage() : "Hämtningen misslyckades");
                } finally {
                    hamtar = false;
                    if (c != null) c.disconnect();
                }
            }
        }).start();
    }

    @PluginMethod
    public void install(PluginCall call) {
        try {
            File apk = apkFil();
            if (!apk.exists()) {
                call.reject("Ingen hämtad fil");
                return;
            }
            JSObject r = new JSObject();
            if (!kanInstallera()) {
                // Första gången måste du tillåta att SalesFlow installerar appar.
                Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
                s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(s);
                r.put("behovertillstand", true);
                call.resolve(r);
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            r.put("behovertillstand", false);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Kunde inte starta installationen");
        }
    }
}
