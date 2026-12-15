package com.karislin.mahjong;

import android.content.Context;
import android.util.AttributeSet;
import com.getcapacitor.CapacitorWebView;

public final class OverlayWebView extends CapacitorWebView {
    public OverlayWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        // The game covers the activity, but its JS still processes the user's shared frames.
        // Only change the renderer notification, leaving the actual window untouched.
        super.onWindowVisibilityChanged(GameOverlayService.isRunning() ? VISIBLE : visibility);
    }

    void syncWindowVisibility() {
        // Sharing can start or stop without a corresponding window transition.
        if (isAttachedToWindow()) onWindowVisibilityChanged(getWindowVisibility());
    }
}
