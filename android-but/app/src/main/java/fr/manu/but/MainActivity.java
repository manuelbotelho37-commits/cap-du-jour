package fr.manu.but;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/* L'appli « But » ouvre la page en ligne de Radar But dans son propre moteur web :
   elle se met à jour toute seule, et ses données restent rangées dans l'appli.
   Le pont « ButApp » donne à la page : les notifications, la vibration,
   et l'écriture des sauvegardes dans Téléchargements/But. */
public class MainActivity extends Activity {
    private static final String PAGE = "https://manuelbotelho37-commits.github.io/cap-du-jour/radar-but/";
    private static final String HOTE = "manuelbotelho37-commits.github.io";
    private static final String CHEMIN = "/cap-du-jour/radar-but";
    private static final String CANAL = "alertes";
    private static final int FICHIER = 41;
    private WebView web;
    private ValueCallback<Uri[]> choix;
    private int numNotif = 1;

    public class Pont {
        @JavascriptInterface
        public boolean estAppli() { return true; }

        @JavascriptInterface
        public boolean notifAutorisee() {
            return Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void demanderNotif() {
            if (Build.VERSION.SDK_INT >= 33) runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 7));
        }

        @JavascriptInterface
        public void notifier(String titre, String texte, String tag) {
            if (!notifAutorisee()) return;
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            Intent ouvrir = new Intent(MainActivity.this, MainActivity.class);
            ouvrir.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent pi = PendingIntent.getActivity(MainActivity.this, 0, ouvrir, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(MainActivity.this, CANAL) : new Notification.Builder(MainActivity.this);
            b.setSmallIcon(R.drawable.ic_stat).setContentTitle(titre).setContentText(texte)
                .setStyle(new Notification.BigTextStyle().bigText(texte))
                .setColor(0xFFE2B84F).setAutoCancel(true).setContentIntent(pi);
            if (Build.VERSION.SDK_INT < 26) b.setPriority(Notification.PRIORITY_HIGH).setDefaults(Notification.DEFAULT_ALL);
            int id = (tag == null || tag.isEmpty()) ? numNotif++ : tag.hashCode();
            nm.notify(id, b.build());
        }

        @JavascriptInterface
        public void vibrer() {
            try {
                Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                long[] m = {0, 200, 80, 200, 80, 200};
                if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createWaveform(m, -1)); else v.vibrate(m, -1);
            } catch (Exception ignored) {}
        }

        /* Écrit un fichier texte dans Téléchargements/But. Renvoie "" si c'est bon, sinon le message d'erreur. */
        @JavascriptInterface
        public String enregistrer(String nom, String contenu) {
            try {
                byte[] octets = contenu.getBytes(StandardCharsets.UTF_8);
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Downloads.DISPLAY_NAME, nom);
                    cv.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                    cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/But");
                    Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (u == null) return "impossible de créer le fichier";
                    try (OutputStream os = getContentResolver().openOutputStream(u)) { os.write(octets); }
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "But");
                    dir.mkdirs();
                    try (FileOutputStream os = new FileOutputStream(new File(dir, nom))) { os.write(octets); }
                }
                return "";
            } catch (Exception e) {
                return String.valueOf(e.getMessage());
            }
        }

        @JavascriptInterface
        public void ouvrir(String url) {
            runOnUiThread(() -> { try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) {} });
        }
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel c = new NotificationChannel(CANAL, "Alertes but", NotificationManager.IMPORTANCE_HIGH);
            c.setDescription("Quand un but devient probable");
            c.enableVibration(true);
            c.setVibrationPattern(new long[]{0, 200, 80, 200, 80, 200});
            ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).createNotificationChannel(c);
        }
        web = new WebView(this);
        web.setBackgroundColor(0xFF09151F);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(s.getUserAgentString() + " ButApp/1");
        web.addJavascriptInterface(new Pont(), "ButApp");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOTE.equals(u.getHost()) && u.getPath() != null && u.getPath().startsWith(CHEMIN)) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            /* Liens « target=_blank » (Winamax, Betclic…) : ouverts dans le navigateur du téléphone. */
            @Override
            public boolean onCreateWindow(WebView v, boolean dialog, boolean geste, android.os.Message msg) {
                WebView tmp = new WebView(MainActivity.this);
                tmp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest r) {
                        try { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); } catch (Exception ignored) {}
                        return true;
                    }
                });
                ((WebView.WebViewTransport) msg.obj).setWebView(tmp);
                msg.sendToTarget();
                return true;
            }

            /* Bouton « Restaurer une sauvegarde » : choisir le fichier dans le téléphone. */
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (choix != null) choix.onReceiveValue(null);
                choix = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try { startActivityForResult(Intent.createChooser(i, "Choisir la sauvegarde"), FICHIER); }
                catch (Exception e) { choix = null; return false; }
                return true;
            }
        });
        web.getSettings().setSupportMultipleWindows(true);
        setContentView(web);
        web.loadUrl(PAGE);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == FICHIER && choix != null) {
            Uri u = (res == RESULT_OK && data != null) ? data.getData() : null;
            choix.onReceiveValue(u == null ? null : new Uri[]{u});
            choix = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] res) {
        if (web != null) web.evaluateJavascript("try{window.onButNotif&&onButNotif()}catch(e){}", null);
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else moveTaskToBack(true);
    }
}
