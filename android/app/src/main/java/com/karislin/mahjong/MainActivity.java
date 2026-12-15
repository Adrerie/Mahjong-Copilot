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
     * Keep recognition active during sharing even if a plugin pauses WebView timers.
     * OverlayWebView handles window visibility separately from the activity lifecycle.
     */
    @Override
    public void onPause() {
        super.onPause();
        if (!GameOverlayService.isRunning()) return;
        WebView view = getBridge() == null ? null : getBridge().getWebView();
        if (view == null) return;
        view.resumeTimers();
        view.onResume();
    }
}
