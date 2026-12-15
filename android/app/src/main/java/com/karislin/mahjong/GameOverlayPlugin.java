package com.karislin.mahjong;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import androidx.core.content.ContextCompat;

/**
 * Thin bridge for the in-game overlay. It only handles the two system authorizations,
 * starting/stopping the foreground service and pushing display text back into it.
 * All recognition and rule decisions stay in the WebView.
 */
@CapacitorPlugin(name = "GameOverlay")
public class GameOverlayPlugin extends Plugin implements GameOverlayService.FrameListener {

    @Override
    public void load() {
        GameOverlayService.setFrameListener(this);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        GameOverlayService.setHostVisible(true);
    }

    @Override
    protected void handleOnStop() {
        GameOverlayService.setHostVisible(false);
        super.handleOnStop();
    }

    @Override
    protected void handleOnDestroy() {
        GameOverlayService.pauseForReview();
        GameOverlayService.setFrameListener(null);
        if (getActivity() != null && getActivity().isFinishing() && GameOverlayService.isRunning()) {
            getContext().stopService(new Intent(getContext(), GameOverlayService.class));
        }
        super.handleOnDestroy();
    }

    @Override
    public void onFrame(String dataUrl, int width, int height, long elapsedMs, String frameId, boolean automatic, String retryOf) {
        JSObject payload = new JSObject();
        payload.put("frameId", frameId);
        payload.put("automatic", automatic);
        if (retryOf != null) payload.put("retryOf", retryOf);
        payload.put("image", dataUrl);
        payload.put("width", width);
        payload.put("height", height);
        payload.put("elapsedMs", elapsedMs);
        // Do not queue screenshots for delivery after the sharing session has ended.
        notifyListeners("frameCaptured", payload, false);
    }

    @Override
    public void onServiceState(boolean running, String reason) {
        if (!running || "running".equals(reason)) {
            android.webkit.WebView view = getBridge().getWebView();
            if (view instanceof OverlayWebView) ((OverlayWebView) view).syncWindowVisibility();
        }
        JSObject payload = new JSObject();
        payload.put("running", running);
        payload.put("reason", reason);
        notifyListeners("overlayState", payload, true);
    }

    private boolean overlayGranted() {
        return Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(getContext());
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("overlayGranted", overlayGranted());
        result.put("running", GameOverlayService.isRunning());
        call.resolve(result);
    }

    @PluginMethod
    public void requestOverlayPermission(PluginCall call) {
        if (overlayGranted()) {
            status(call);
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:" + getContext().getPackageName()));
            startActivityForResult(call, intent, "overlayResult");
        } catch (Exception e) {
            call.reject("Cannot open overlay permission settings: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void overlayResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        status(call);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (!overlayGranted()) {
            call.reject("Overlay permission is not granted yet");
            return;
        }
        if (GameOverlayService.isRunning()) {
            status(call);
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No foreground activity to request screen capture");
            return;
        }
        MediaProjectionManager manager =
            (MediaProjectionManager) activity.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (manager == null) {
            call.reject("Screen capture is not available on this device");
            return;
        }
        startActivityForResult(call, manager.createScreenCaptureIntent(), "projectionResult");
    }

    @ActivityCallback
    private void projectionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Screen capture permission was not granted");
            return;
        }
        Intent service = new Intent(getContext(), GameOverlayService.class)
            .setAction(GameOverlayService.ACTION_START)
            .putExtra(GameOverlayService.EXTRA_RESULT_CODE, result.getResultCode())
            .putExtra(GameOverlayService.EXTRA_RESULT_DATA, result.getData());
        try {
            ContextCompat.startForegroundService(getContext(), service);
        } catch (Exception e) {
            call.reject("Cannot start the overlay service: " + e.getMessage());
            return;
        }
        JSObject response = new JSObject();
        response.put("running", true);
        response.put("overlayGranted", true);
        call.resolve(response);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Intent service = new Intent(getContext(), GameOverlayService.class)
            .setAction(GameOverlayService.ACTION_STOP);
        try {
            getContext().startService(service);
        } catch (Exception e) {
            call.reject("Cannot stop the overlay service: " + e.getMessage());
            return;
        }
        JSObject response = new JSObject();
        response.put("running", false);
        call.resolve(response);
    }

    @PluginMethod
    public void setText(PluginCall call) {
        new Handler(Looper.getMainLooper()).post(() -> {
            boolean accepted = GameOverlayService.applyText(
                call.getString("frameId", ""), call.getBoolean("pauseAuto", false),
                call.getString("collapsed", ""), call.getString("expanded", ""), call.getString("warning", ""),
                call.getBoolean("retryGap", false));
            JSObject result = new JSObject();
            result.put("accepted", accepted);
            call.resolve(result);
        });
    }
}
