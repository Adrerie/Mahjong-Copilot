package com.karislin.mahjong;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * Foreground service that owns the user-granted screen capture session and a floating ball.
 * A tap on the ball grabs exactly one frame and hands it to the WebView, which owns all
 * recognition and rule logic. Nothing is stored to disk and nothing is uploaded.
 */
public class GameOverlayService extends Service {
    public static final String ACTION_START = "com.karislin.mahjong.overlay.START";
    public static final String ACTION_STOP = "com.karislin.mahjong.overlay.STOP";
    public static final String ACTION_SET_TEXT = "com.karislin.mahjong.overlay.SET_TEXT";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";
    public static final String EXTRA_COLLAPSED = "collapsed";
    public static final String EXTRA_EXPANDED = "expanded";
    public static final String EXTRA_WARNING = "warning";

    private static final String CHANNEL_ID = "mahjong-overlay";
    private static final String TAG = "GameOverlay";
    private static final int NOTIFICATION_ID = 41;
    private static final int MAX_FRAME_EDGE = 1600;

    /** Set while the service is alive so the plugin can report honest status. */
    private static GameOverlayService current;

    public interface FrameListener {
        void onFrame(String dataUrl, int width, int height, long elapsedMs);

        void onServiceState(boolean running, String reason);
    }

    private static FrameListener listener;

    public static void setFrameListener(FrameListener value) {
        listener = value;
    }

    public static boolean isRunning() {
        return current != null;
    }

    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private Handler handler;
    private WindowManager windowManager;
    private View ball;
    private TextView ballLabel;
    private LinearLayout panel;
    private TextView collapsedView;
    private TextView detailView;
    private WindowManager.LayoutParams ballParams;
    private WindowManager.LayoutParams panelParams;
    private boolean expanded;
    private String collapsedText = "";
    private String expandedText = "";
    private String warningText = "";
    private int captureWidth, captureHeight, captureDensity;
    private BroadcastReceiver screenReceiver;
    /** Frames are consumed here, never on the main thread: encoding a 1600px JPEG blocks UI. */
    private HandlerThread captureThread;
    private Handler captureHandler;
    private final Object frameLock = new Object();
    private boolean captureRequested;
    private boolean frameInFlight;
    private static final long CAPTURE_TIMEOUT_MS = 1500L;
    private static final String BALL_IDLE = "识";
    private static final String BALL_BUSY = "…";

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        handler = new Handler(Looper.getMainLooper());
        captureThread = new HandlerThread("mahjong-frame-capture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());
        windowManager = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        createNotificationChannel();
        screenReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) {
                    // Screen off invalidates the capture session; the user re-authorizes next time.
                    stopSelfAndCleanup("screen-off");
                }
            }
        };
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        registerReceiver(screenReceiver, filter);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            stopSelfAndCleanup("user-request");
            return START_NOT_STICKY;
        }
        if (ACTION_SET_TEXT.equals(action)) {
            collapsedText = safe(intent.getStringExtra(EXTRA_COLLAPSED));
            expandedText = safe(intent.getStringExtra(EXTRA_EXPANDED));
            warningText = safe(intent.getStringExtra(EXTRA_WARNING));
            renderPanel();
            return START_STICKY;
        }
        startInForeground();
        if (ACTION_START.equals(action) && projection == null) {
            Intent data = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent.class)
                : intent.getParcelableExtra(EXTRA_RESULT_DATA);
            int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
            if (data != null) {
                try {
                    attachProjection(resultCode, data);
                } catch (Exception error) {
                    stopSelfAndCleanup("start failed: " + error);
                }
            }
        }
        return START_NOT_STICKY;
    }

    private static String safe(String value) {
        return value == null ? "" : value;
    }

    private void startInForeground() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent content = PendingIntent.getActivity(this, 0, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent stop = new Intent(this, GameOverlayService.class).setAction(ACTION_STOP);
        PendingIntent stopIntent = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.app_name))
            .setContentText("点击悬浮球识别当前画面")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setOngoing(true)
            .setContentIntent(content)
            .addAction(0, "停止识别", stopIntent)
            .build();
        if (Build.VERSION.SDK_INT >= 29) {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "游戏内悬浮识别",
            NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.createNotificationChannel(channel);
    }

    private void attachProjection(int resultCode, Intent data) {
        try {
            MediaProjectionManager manager = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            projection = manager.getMediaProjection(resultCode, data);
        } catch (Exception e) {
            stopSelfAndCleanup("projection-denied");
            return;
        }
        if (projection == null) {
            stopSelfAndCleanup("projection-denied");
            return;
        }
        projection.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() {
                // The system revoked capture (user stopped it or the app went away).
                stopSelfAndCleanup("projection-stopped");
            }
        }, handler);
        readDisplayMetrics();
        createVirtualDisplay();
        addOverlayViews();
        current = this;
        if (listener != null) listener.onServiceState(true, "running");
    }

    private void readDisplayMetrics() {
        DisplayMetrics metrics = new DisplayMetrics();
        DisplayManager displayManager = (DisplayManager) getSystemService(Context.DISPLAY_SERVICE);
        Display defaultDisplay = displayManager != null ? displayManager.getDisplay(Display.DEFAULT_DISPLAY) : null;
        if (defaultDisplay != null) {
            defaultDisplay.getRealMetrics(metrics);
        } else {
            metrics.setTo(getResources().getDisplayMetrics());
        }
        captureWidth = metrics.widthPixels;
        captureHeight = metrics.heightPixels;
        captureDensity = metrics.densityDpi;
    }

    private void createVirtualDisplay() {
        releaseCapture();
        reader = ImageReader.newInstance(captureWidth, captureHeight, PixelFormat.RGBA_8888, 2);
        // The queue must always be drained: two unreleased buffers stall the mirrored display,
        // which freezes the captured screen and makes every later acquireLatestImage() return null.
        reader.setOnImageAvailableListener(this::onImageAvailable, captureHandler);
        display = projection.createVirtualDisplay("mahjong-overlay", captureWidth, captureHeight, captureDensity,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, captureHandler);
        if (display == null) {
            throw new IllegalStateException("virtual display rejected");
        }
    }

    private void releaseCapture() {
        if (display != null) {
            display.release();
            display = null;
        }
        if (reader != null) {
            reader.close();
            reader = null;
        }
    }

    private void addOverlayViews() {
        int type = Build.VERSION.SDK_INT >= 26
            ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            : WindowManager.LayoutParams.TYPE_PHONE;
        if (ball == null) {
            TextView dot = new TextView(this);
            dot.setText(BALL_IDLE);
            dot.setTextColor(Color.WHITE);
            dot.setTextSize(16f);
            dot.setGravity(Gravity.CENTER);
            GradientDrawable shape = new GradientDrawable();
            shape.setShape(GradientDrawable.OVAL);
            shape.setColor(Color.parseColor("#1F2A44"));
            shape.setStroke(3, Color.parseColor("#8CE99A"));
            dot.setBackground(shape);
            ball = dot;
            ballLabel = dot;
            ballParams = new WindowManager.LayoutParams(dp(52), dp(52), type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
            ballParams.gravity = Gravity.BOTTOM | Gravity.START;
            ballParams.x = dp(16);
            ballParams.y = dp(140);
            ball.setOnTouchListener(new View.OnTouchListener() {
                private int startX, startY;
                private float touchX, touchY;
                private boolean moved;

                @Override
                public boolean onTouch(View view, MotionEvent event) {
                    switch (event.getActionMasked()) {
                        case MotionEvent.ACTION_DOWN:
                            startX = ballParams.x;
                            startY = ballParams.y;
                            touchX = event.getRawX();
                            touchY = event.getRawY();
                            moved = false;
                            return true;
                        case MotionEvent.ACTION_MOVE:
                            int dx = (int) (event.getRawX() - touchX);
                            int dy = (int) (event.getRawY() - touchY);
                            if (Math.abs(dx) > dp(6) || Math.abs(dy) > dp(6)) moved = true;
                            // Gravity is BOTTOM|START: x grows rightward and y grows upward, so a
                            // downward drag subtracts dy. One drag moves the ball and its panel.
                            moveAnchor(startX + dx, startY - dy);
                            return true;
                        case MotionEvent.ACTION_UP:
                            if (!moved) requestCapture();
                            return true;
                        default:
                            return false;
                    }
                }
            });
            windowManager.addView(ball, ballParams);
        } else if (ball.getParent() == null) {
            windowManager.addView(ball, ballParams);
        }

        if (panel == null) {
            panel = new LinearLayout(this);
            panel.setOrientation(LinearLayout.VERTICAL);
            GradientDrawable shape = new GradientDrawable();
            shape.setCornerRadius(dp(12));
            shape.setColor(Color.parseColor("#E61F2A44"));
            shape.setStroke(2, Color.parseColor("#8CE99A"));
            panel.setBackground(shape);
            panel.setPadding(dp(10), dp(8), dp(10), dp(8));

            collapsedView = new TextView(this);
            collapsedView.setTextColor(Color.WHITE);
            collapsedView.setTextSize(13f);
            collapsedView.setMaxLines(4);
            panel.addView(collapsedView);

            detailView = new TextView(this);
            detailView.setTextColor(Color.parseColor("#D7E3F4"));
            detailView.setTextSize(12f);
            detailView.setVisibility(View.GONE);
            panel.addView(detailView);

            TextView open = new TextView(this);
            open.setText("展开 / 收起详情");
            open.setTextColor(Color.parseColor("#8CE99A"));
            open.setTextSize(11f);
            open.setPadding(0, dp(6), 0, 0);
            panel.addView(open);
            open.setOnClickListener(v -> {
                expanded = !expanded;
                renderPanel();
            });

            panel.setVisibility(View.GONE);
            panelParams = new WindowManager.LayoutParams(dp(232), WindowManager.LayoutParams.WRAP_CONTENT, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
            panelParams.gravity = Gravity.BOTTOM | Gravity.START;
            panelParams.x = dp(16);
            panelParams.y = dp(200);
            windowManager.addView(panel, panelParams);
        } else if (panel.getParent() == null) {
            windowManager.addView(panel, panelParams);
        }
        renderPanel();
    }

    private void safeUpdate(View view, WindowManager.LayoutParams params) {
        try {
            windowManager.updateViewLayout(view, params);
        } catch (Exception ignored) {
            // The window can disappear while the user drags; the next frame re-adds it.
        }
    }

    private void renderPanel() {
        if (panel == null || collapsedView == null) return;
        if (collapsedText.isEmpty()) expanded = false;
        boolean showDetails = expanded && !expandedText.isEmpty();
        collapsedView.setText(warningText.isEmpty() ? collapsedText : collapsedText + "\n⚠ " + warningText);
        collapsedView.setVisibility(showDetails ? View.GONE : View.VISIBLE);
        detailView.setText(expandedText);
        detailView.setVisibility(showDetails ? View.VISIBLE : View.GONE);
        panel.setVisibility(collapsedText.isEmpty() ? View.GONE : View.VISIBLE);
        // Text length changes the panel height, which changes how far up it may sit.
        panel.post(this::anchorPanel);
    }

    /**
     * A ball tap only asks for a frame; the capture thread delivers it as soon as the display
     * composes one. A motionless table produces no new frame, so the ball label changes to force
     * a composition, and the watchdog reports honestly instead of leaving the tap silently dead.
     */
    private void requestCapture() {
        if (reader == null || projection == null) {
            Log.i(TAG, "tap ignored: no capture session");
            return;
        }
        synchronized (frameLock) {
            if (captureRequested || frameInFlight) {
                // A stuck request here is the "ball does nothing" signature.
                Log.i(TAG, "tap ignored: previous capture still pending");
                return;
            }
            captureRequested = true;
        }
        Log.i(TAG, "tap: capture requested");
        handler.post(this::setBallBusy);
        handler.postDelayed(captureWatchdog, CAPTURE_TIMEOUT_MS);
    }

    private final Runnable captureWatchdog = new Runnable() {
        @Override
        public void run() {
            boolean timedOut;
            synchronized (frameLock) {
                timedOut = captureRequested && !frameInFlight;
                if (timedOut) captureRequested = false;
            }
            setBallIdle();
            if (timedOut) {
                Log.i(TAG, "no frame within " + CAPTURE_TIMEOUT_MS + "ms: captured display is idle");
                if (listener != null) listener.onServiceState(true, "capture-timeout");
            }
        }
    };

    private void onImageAvailable(ImageReader source) {
        Image image = null;
        try {
            image = source.acquireLatestImage();
        } catch (Exception ignored) {
            // The reader can close while the service is stopping.
        }
        if (image == null) return;
        boolean wanted;
        synchronized (frameLock) {
            wanted = captureRequested && !frameInFlight;
            if (wanted) frameInFlight = true;
        }
        if (!wanted) {
            image.close();
            return;
        }
        try {
            publishFrame(image);
        } catch (Exception e) {
            if (listener != null) listener.onServiceState(true, "capture-failed:" + e.getMessage());
        } finally {
            image.close();
            synchronized (frameLock) {
                captureRequested = false;
                frameInFlight = false;
            }
            handler.removeCallbacks(captureWatchdog);
            handler.post(this::setBallIdle);
        }
    }

    private void publishFrame(Image image) {
        long start = SystemClock.elapsedRealtime();
        Bitmap frame = toBitmap(image);
        Bitmap scaled = scaleDown(frame);
        if (scaled != frame) frame.recycle();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        scaled.compress(Bitmap.CompressFormat.JPEG, 82, out);
        int width = scaled.getWidth(), height = scaled.getHeight();
        scaled.recycle();
        String dataUrl = "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        long ms = SystemClock.elapsedRealtime() - start;
        // listener=false means the WebView never receives the frame: the ball looks dead although
        // capture worked. That distinction is invisible on screen, so it is logged here.
        Log.i(TAG, "frame " + width + "x" + height + " encoded in " + ms + "ms listener=" + (listener != null));
        if (listener != null) listener.onFrame(dataUrl, width, height, ms);
    }

    private void setBallBusy() {
        if (ballLabel != null) ballLabel.setText(BALL_BUSY);
    }

    private void setBallIdle() {
        if (ballLabel != null) ballLabel.setText(BALL_IDLE);
    }

    private static Bitmap toBitmap(Image image) {
        Image.Plane plane = image.getPlanes()[0];
        ByteBuffer buffer = plane.getBuffer();
        int pixelStride = plane.getPixelStride();
        int rowStride = plane.getRowStride();
        int rowPadding = rowStride - pixelStride * image.getWidth();
        int paddedWidth = image.getWidth() + (pixelStride > 0 ? rowPadding / pixelStride : 0);
        Bitmap padded = Bitmap.createBitmap(paddedWidth, image.getHeight(), Bitmap.Config.ARGB_8888);
        padded.copyPixelsFromBuffer(buffer);
        if (paddedWidth == image.getWidth()) return padded;
        Bitmap cropped = Bitmap.createBitmap(padded, 0, 0, image.getWidth(), image.getHeight());
        padded.recycle();
        return cropped;
    }

    private static Bitmap scaleDown(Bitmap source) {
        int width = source.getWidth(), height = source.getHeight();
        int longest = Math.max(width, height);
        if (longest <= MAX_FRAME_EDGE) return source;
        float scale = MAX_FRAME_EDGE / (float) longest;
        return Bitmap.createScaledBitmap(source,
            Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), true);
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // Rotation invalidates the mirrored size; rebuild the virtual display with the new metrics.
        if (projection != null) {
            readDisplayMetrics();
            createVirtualDisplay();
        }
        if (ball != null && ballParams != null) {
            // The old position can be off-screen after the display size flips.
            moveAnchor(ballParams.x, ballParams.y);
        }
    }

    @Override
    public void onDestroy() {
        if (screenReceiver != null) {
            try {
                unregisterReceiver(screenReceiver);
            } catch (Exception ignored) {
                // Receiver may already be gone after a crash-restart.
            }
            screenReceiver = null;
        }
        handler.removeCallbacks(captureWatchdog);
        releaseCapture();
        if (captureThread != null) {
            captureThread.quitSafely();
            captureThread = null;
            captureHandler = null;
        }
        current = null;
        if (listener != null) listener.onServiceState(false, "stopped");
        super.onDestroy();
    }

    private void stopSelfAndCleanup(String reason) {
        handler.removeCallbacks(captureWatchdog);
        synchronized (frameLock) {
            captureRequested = false;
            frameInFlight = false;
        }
        releaseCapture();
        if (projection != null) {
            try {
                projection.stop();
            } catch (Exception ignored) {
                // Already stopped by the system.
            }
            projection = null;
        }
        removeOverlayViews();
        NotificationManagerCompat.from(this).cancel(NOTIFICATION_ID);
        if (listener != null) listener.onServiceState(false, reason);
        stopForeground(true);
        stopSelf();
    }

    private void removeOverlayViews() {
        try {
            if (ball != null && ball.getParent() != null) windowManager.removeView(ball);
        } catch (Exception ignored) {
        }
        try {
            if (panel != null && panel.getParent() != null) windowManager.removeView(panel);
        } catch (Exception ignored) {
        }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    /**
     * The ball must stay fully inside the screen. Without this an inverted drag can park it
     * against a system edge, where it looks gone and cannot be tapped.
     */
    private int clampX(int value) {
        return Math.max(0, Math.min(value, captureWidth - dp(52)));
    }

    private int clampY(int value) {
        return Math.max(0, Math.min(value, captureHeight - dp(52)));
    }

    /** Move the ball and keep the advice panel anchored just above it. */
    private void moveAnchor(int x, int y) {
        ballParams.x = clampX(x);
        ballParams.y = clampY(y);
        safeUpdate(ball, ballParams);
        anchorPanel();
    }

    /**
     * The panel follows the ball instead of sitting at a fixed corner, and stays fully on
     * screen: a panel that runs off the edge cannot be read or dismissed.
     */
    private void anchorPanel() {
        if (panel == null || panelParams == null || ballParams == null) return;
        int panelHeight = panel.getHeight() > 0 ? panel.getHeight() : dp(150);
        panelParams.x = Math.max(0, Math.min(ballParams.x, captureWidth - dp(232)));
        panelParams.y = Math.max(0, Math.min(ballParams.y + dp(60), captureHeight - panelHeight - dp(8)));
        safeUpdate(panel, panelParams);
    }
}
