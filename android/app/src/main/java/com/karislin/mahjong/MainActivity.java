package com.karislin.mahjong;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RealTableDetectorPlugin.class);
        registerPlugin(GameOverlayPlugin.class);
        super.onCreate(savedInstanceState);
    }

    /**
     * Recognition runs inside this WebView. When the game covers the screen the activity stops and
     * Capacitor freezes JavaScript, so the ball is tapped and literally nothing happens until the
     * user comes back to the app. Keep the renderer alive while, and only while, the overlay runs.
     */
    @Override
    public void onPause() {
        super.onPause();
        if (!GameOverlayService.isRunning()) return;
        WebView view = getBridge() == null ? null : getBridge().getWebView();
        if (view == null) return;
        // Both calls act on the whole renderer: pauseTimers() is what stops the ball's handler
        // from ever running while the game is on top, so undo it here rather than in the plugin.
        view.resumeTimers();
        view.onResume();
    }
}
