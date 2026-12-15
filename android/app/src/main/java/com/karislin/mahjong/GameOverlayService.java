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
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * Foreground service that owns the user-granted screen capture session and a floating ball.
 * A tap or an explicitly enabled refresh grabs one frame for the WebView, which owns all
 * recognition and rule logic. Nothing is stored to disk and nothing is uploaded.
 */
public class GameOverlayService extends Service {
    public static final String ACTION_START = "com.karislin.mahjong.overlay.START";
    public static final String ACTION_STOP = "com.karislin.mahjong.overlay.STOP";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";

    private static final String CHANNEL_ID = "mahjong-overlay";
    private static final String TAG = "GameOverlay";
    private static final int NOTIFICATION_ID = 41;
    private static final int MAX_FRAME_EDGE = 1600;

    /** Set while the service is alive so the plugin can report honest status. */
    private static volatile GameOverlayService current;
    // The user reviews tiles in the app itself. Never cover those controls with our overlay.
    private static boolean hostVisible;

    public interface FrameListener {
        void onFrame(String dataUrl, int width, int height, long elapsedMs, String frameId, boolean automatic, String retryOf);

        void onServiceState(boolean running, String reason);
    }

    private static volatile FrameListener listener;

    public static void setFrameListener(FrameListener value) {
        listener = value;
    }

    public static boolean isRunning() {
        return current != null;
    }

    static void setHostVisible(boolean visible) {
        hostVisible = visible;
        GameOverlayService service = current;
        if (service == null) return;
        if (visible) pauseForReview();
        if (service.ball != null) service.ball.setVisibility(visible ? View.GONE : View.VISIBLE);
        service.renderPanel();
    }

    public static void pauseForReview() {
        GameOverlayService service = current;
        if (service != null) {
            service.cancelRequest();
            service.pauseAuto();
        }
    }

    private MediaProjection projection;
    private VirtualDisplay display;
    private volatile ImageReader reader;
    private MediaProjection.Callback projectionCallback;
    private Handler handler;
    private WindowManager windowManager;
    private View ball;
    private TextView ballLabel;
    private LinearLayout panel;
    private TextView collapsedView;
    private TextView detailView;
    private ScrollView detailScroll;
    private TextView autoButton;
    private TextView openButton;
    private WindowManager.LayoutParams ballParams;
    private WindowManager.LayoutParams panelParams;
    private boolean expanded;
    private String collapsedText = "";
    private String expandedText = "";
    private String warningText = "";
    private int screenWidth, screenHeight, screenDensity;
    private int captureDensity;
    private BroadcastReceiver screenReceiver;
    /** Frames are consumed here, never on the main thread: encoding a 1600px JPEG blocks UI. */
    private HandlerThread captureThread;
    private Handler captureHandler;
    private final Object frameLock = new Object();
    private boolean captureRequested;
    private boolean frameInFlight;
    private static final long CAPTURE_TIMEOUT_MS = 1500L;
    private static final long REFRESH_MS = 1500L;
    private long captureStartedAt;
    // Main thread only. A reply must belong to this request, including after a restart.
    private static long nextFrameId;
    private String pendingFrameId;
    private boolean autoEnabled, autoStarted, automaticRequest;
    private String retryOf;
    private final Runnable retryGap = () -> {
        if (current != this || hostVisible || retryOf == null || !retryOf.equals(pendingFrameId)) return;
        pendingFrameId = null;
        requestCapture(automaticRequest, retryOf);
    };
    private final Runnable refresh = () -> {
        if (autoEnabled) requestCapture(true);
    };
    private final Runnable analysisTimeout = () -> {
        pendingFrameId = null;
        captureFailed("识别超时，点球重试");
    };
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

    // Called on the main thread, serialized with capture, pause and shutdown.
    static boolean applyText(String frameId, boolean pause, String collapsed, String expanded, String warning, boolean retryGap) {
        GameOverlayService service = current;
        if (service == null || service.projection == null) return false;
        if (retryGap) {
            if (hostVisible || service.retryOf != null || !frameId.equals(service.pendingFrameId)) return false;
            service.handler.removeCallbacks(service.analysisTimeout);
            service.retryOf = frameId;
            // Keep the request reserved until the game's blinking selection is visible again.
            service.collapsedText = collapsed;
            service.expandedText = expanded;
            service.warningText = "";
            service.renderPanel();
            service.setBallIdle();
            // A call can leave a selected tile invisible through the first part
            // of the animation. On auto-refresh, take the one retry halfway to
            // the next normal capture. A manual tap keeps its short response.
            service.handler.postDelayed(service.retryGap, service.automaticRequest ? REFRESH_MS / 2 : 260L);
            return true;
        }
        if (frameId.isEmpty()) {
            // A photo or manual correction supersedes an outstanding game frame.
            service.cancelRequest();
            service.pauseAuto();
        } else {
            if (!frameId.equals(service.pendingFrameId) || frameId.equals(service.retryOf)) return false;
            service.pendingFrameId = null;
            service.retryOf = null;
            service.handler.removeCallbacks(service.analysisTimeout);
            service.setBallIdle();
            if (pause) service.pauseAuto();
        }
        // A manual answer describes one frame only. Do not present it as a live wait.
        String snapshot = !service.autoEnabled && !pause && !collapsed.isEmpty() ? "单次 · " : "";
        service.collapsedText = snapshot + collapsed;
        service.expandedText = snapshot + expanded;
        service.warningText = warning;
        service.renderPanel();
        service.scheduleRefresh();
        return true;
    }

    private Notification sharingNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent content = PendingIntent.getActivity(this, 0, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent stop = new Intent(this, GameOverlayService.class).setAction(ACTION_STOP);
        PendingIntent stopIntent = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(autoEnabled ? "正在自动识别共享画面，间隔至少 1.5 秒"
                : autoStarted ? "自动刷新已暂停，仍在共享画面，可点球识别" : "正在共享画面，点悬浮球识别一次")
            .setOnlyAlertOnce(true)
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setOngoing(true)
            .setContentIntent(content)
            .addAction(0, "停止分享", stopIntent)
            .build();
    }

    private void updateNotification() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null && manager.areNotificationsEnabled()) {
            try {
                manager.notify(NOTIFICATION_ID, sharingNotification());
            } catch (SecurityException denied) {
                Log.i(TAG, "Notification permission unavailable");
            }
        }
    }

    private void startInForeground() {
        Notification notification = sharingNotification();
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
        projectionCallback = new MediaProjection.Callback() {
            @Override
            public void onCapturedContentResize(int width, int height) {
                if (projectionCallback == this) resizeCapture(width, height);
            }

            @Override
            public void onStop() {
                // The system revoked capture (user stopped it or the app went away).
                if (projectionCallback == this) stopSelfAndCleanup("projection-stopped");
            }
        };
        projection.registerCallback(projectionCallback, handler);
        readDisplayMetrics();
        captureDensity = screenDensity;
        reader = createReader(screenWidth, screenHeight);
        display = projection.createVirtualDisplay("mahjong-overlay", screenWidth, screenHeight, captureDensity,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, captureHandler);
        if (display == null) throw new IllegalStateException("virtual display rejected");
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
        screenWidth = metrics.widthPixels;
        screenHeight = metrics.heightPixels;
        screenDensity = metrics.densityDpi;
    }

    private ImageReader createReader(int width, int height) {
        ImageReader next = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2);
        try {
            // Always drain the queue, even when no tap is pending.
            next.setOnImageAvailableListener(this::onImageAvailable, captureHandler);
            return next;
        } catch (RuntimeException error) {
            next.close();
            throw error;
        }
    }

    private void retireReader(ImageReader old) {
        if (old == null) return;
        old.setOnImageAvailableListener(null, null);
        // Closing the reader invalidates even an acquired Image. Finish encoding first.
        captureHandler.post(old::close);
    }

    private void resizeCapture(int width, int height) {
        if (display == null || reader == null || width <= 0 || height <= 0) return;
        boolean sameSize = reader.getWidth() == width && reader.getHeight() == height;
        if (sameSize && captureDensity == screenDensity) return;

        ImageReader next = null;
        try {
            // A projection grants one virtual display. Only its output surface changes.
            if (!sameSize) {
                next = createReader(width, height);
                display.setSurface(null);
            }
            display.resize(width, height, screenDensity);
            captureDensity = screenDensity;
            if (next != null) {
                ImageReader old = reader;
                synchronized (frameLock) {
                    display.setSurface(next.getSurface());
                    reader = next;
                    // An outstanding tap can still consume a frame at the new size.
                    frameInFlight = false;
                }
                next = null;
                retireReader(old);
                if (captureRequested) {
                    handler.removeCallbacks(captureWatchdog);
                    handler.postDelayed(captureWatchdog, CAPTURE_TIMEOUT_MS);
                } else if (pendingFrameId != null && !pendingFrameId.equals(retryOf)) {
                    // Replace an already delivered frame, preserving the tap and its retry limit.
                    // A scheduled gap retry will use the new reader on its own.
                    handler.removeCallbacks(analysisTimeout);
                    pendingFrameId = null;
                    requestCapture(automaticRequest, retryOf);
                }
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "Failed to resize projection", error);
            retireReader(next);
            stopSelfAndCleanup("resize-failed");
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
            dot.setVisibility(hostVisible ? View.GONE : View.VISIBLE);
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
                            if (!moved) requestCapture(false);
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
            // Keep the controls reachable even with long advice in landscape.
            detailScroll = new ScrollView(this);
            detailScroll.addView(detailView);
            detailScroll.setVisibility(View.GONE);
            panel.addView(detailScroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

            View.OnClickListener review = v -> {
                pauseForReview();
                try {
                    startActivity(new Intent(this, MainActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
                } catch (RuntimeException error) {
                    Log.w(TAG, "Cannot open review screen", error);
                }
            };
            collapsedView.setOnClickListener(review);
            detailView.setOnClickListener(review);

            LinearLayout controls = new LinearLayout(this);
            panel.addView(controls);
            openButton = control(controls, "展开");
            openButton.setOnClickListener(v -> {
                expanded = !expanded;
                renderPanel();
            });
            autoButton = control(controls, "自动刷新");
            autoButton.setOnClickListener(v -> {
                if (autoEnabled) {
                    pauseAuto();
                } else {
                    autoStarted = autoEnabled = true;
                    updateNotification();
                    captureStartedAt = SystemClock.uptimeMillis() - REFRESH_MS;
                    collapsedText = expandedText = "正在重看当前手牌…";
                    warningText = "";
                    renderPanel();
                    scheduleRefresh();
                }
            });
            TextView stop = control(controls, "停止分享");
            stop.setTextColor(Color.parseColor("#FFB5AD"));
            stop.setOnClickListener(v -> stopSelfAndCleanup("user-request"));

            panel.setVisibility(View.GONE);
            panelParams = new WindowManager.LayoutParams(Math.min(dp(232), screenWidth), WindowManager.LayoutParams.WRAP_CONTENT, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
            panelParams.gravity = Gravity.BOTTOM | Gravity.START;
            panelParams.x = dp(16);
            panelParams.y = dp(200);
            windowManager.addView(panel, panelParams);
        } else if (panel.getParent() == null) {
            windowManager.addView(panel, panelParams);
        }
        moveAnchor(ballParams.x, ballParams.y);
        renderPanel();
    }

    private TextView control(LinearLayout row, String label) {
        TextView button = new TextView(this);
        button.setText(label);
        button.setTextColor(Color.parseColor("#8CE99A"));
        button.setTextSize(12f);
        button.setGravity(Gravity.CENTER);
        row.addView(button, new LinearLayout.LayoutParams(0, dp(44), 1f));
        return button;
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
        openButton.setText(expanded ? "收起" : "展开");
        autoButton.setText(autoEnabled ? "暂停刷新" : autoStarted ? "恢复刷新" : "自动刷新");
        boolean showDetails = expanded && !expandedText.isEmpty();
        collapsedView.setText(warningText.isEmpty() ? collapsedText : collapsedText + "\n⚠ " + warningText);
        collapsedView.setVisibility(showDetails ? View.GONE : View.VISIBLE);
        detailView.setText(expandedText);
        detailScroll.setVisibility(showDetails ? View.VISIBLE : View.GONE);
        panel.setVisibility(hostVisible || (collapsedText.isEmpty() && !autoStarted) ? View.GONE : View.VISIBLE);
        // Text length changes the panel height, which changes how far up it may sit.
        panel.post(this::anchorPanel);
    }

    private void scheduleRefresh() {
        handler.removeCallbacks(refresh);
        if (autoEnabled && pendingFrameId == null && !captureRequested) {
            handler.postAtTime(refresh, Math.max(captureStartedAt + REFRESH_MS, SystemClock.uptimeMillis() + 250L));
        }
    }

    private void cancelRequest() {
        handler.removeCallbacks(retryGap);
        boolean cancelledRetry = retryOf != null;
        retryOf = null;
        handler.removeCallbacks(captureWatchdog);
        handler.removeCallbacks(analysisTimeout);
        pendingFrameId = null;
        synchronized (frameLock) {
            // An encoder already running keeps its slot until finishFrame discards it.
            captureRequested = false;
        }
        setBallIdle();
        if (cancelledRetry) {
            collapsedText = expandedText = "已取消重看，点球重试";
            warningText = "";
            renderPanel();
        }
    }

    private void pauseAuto() {
        if (!autoEnabled) return;
        autoEnabled = false;
        handler.removeCallbacks(refresh);
        if (automaticRequest && (captureRequested || pendingFrameId != null)) cancelRequest();
        // A paused table may change under us (in particular after a call or kong).
        // The next error, correction or manual capture will supply its own text.
        collapsedText = expandedText = "刷新已暂停，点「识」重看手牌";
        warningText = "";
        updateNotification();
        renderPanel();
    }

    private void captureFailed(String message) {
        retryOf = null;
        setBallIdle();
        pauseAuto();
        collapsedText = expandedText = message;
        warningText = "";
        renderPanel();
    }

    /**
     * A tap or timer only asks for a frame; the capture thread delivers it when the display
     * composes one. A motionless table produces no new frame, so the ball label changes to force
     * a composition, and the watchdog reports honestly instead of leaving the tap silently dead.
     */
    private void requestCapture(boolean automatic) {
        requestCapture(automatic, null);
    }

    private void requestCapture(boolean automatic, String originalFrame) {
        if (reader == null || projection == null) {
            Log.i(TAG, "tap ignored: no capture session");
            return;
        }
        synchronized (frameLock) {
            if (captureRequested || frameInFlight || pendingFrameId != null) {
                // A stuck request here is the "ball does nothing" signature.
                Log.i(TAG, "tap ignored: previous capture still pending");
                return;
            }
            captureRequested = true;
        }
        handler.removeCallbacks(refresh);
        automaticRequest = automatic;
        retryOf = originalFrame;
        captureStartedAt = SystemClock.uptimeMillis();
        if (!automatic && originalFrame == null) Log.i(TAG, "tap: capture requested");
        setBallBusy();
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
            if (timedOut) {
                captureFailed("未取到画面，点球重试");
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
            wanted = source == reader && captureRequested && !frameInFlight;
            if (wanted) frameInFlight = true;
        }
        if (!wanted) {
            image.close();
            return;
        }
        try {
            publishFrame(source, image);
        } catch (Exception e) {
            handler.post(() -> {
                if (finishFrame(source)) {
                    captureFailed("取帧失败，点球重试");
                    if (listener != null) listener.onServiceState(true, "capture-failed:" + e.getMessage());
                }
            });
        } finally {
            image.close();
        }
    }

    // Delivery, resize and teardown run on the main thread. An old frame must never
    // complete a request for the replacement reader or update a stopped overlay.
    private boolean finishFrame(ImageReader source) {
        if (source != reader) return false;
        boolean accepted;
        synchronized (frameLock) {
            accepted = captureRequested;
            captureRequested = false;
            frameInFlight = false;
        }
        handler.removeCallbacks(captureWatchdog);
        if (!accepted) {
            setBallIdle();
            scheduleRefresh();
            return false;
        }
        return true;
    }

    private void publishFrame(ImageReader source, Image image) {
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
        handler.post(() -> {
            if (!finishFrame(source)) return;
            FrameListener target = listener;
            if (target == null) {
                captureFailed("请打开助手后重试");
                return;
            }
            pendingFrameId = Long.toString(++nextFrameId);
            handler.postDelayed(analysisTimeout, 10000L);
            target.onFrame(dataUrl, width, height, ms, pendingFrameId, automaticRequest, retryOf);
        });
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
        readDisplayMetrics();
        if (reader != null) {
            // Android 14+ may mirror a single app smaller than the physical screen.
            // Its size comes from onCapturedContentResize, not the device configuration.
            if (Build.VERSION.SDK_INT >= 34) {
                resizeCapture(reader.getWidth(), reader.getHeight());
            } else {
                resizeCapture(screenWidth, screenHeight);
            }
        }
        if (ball != null && ballParams != null) {
            ballParams.width = ballParams.height = dp(52);
            if (panelParams != null) panelParams.width = Math.min(dp(232), screenWidth);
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
        cleanupSession();
        if (captureThread != null) {
            captureThread.quitSafely();
            captureThread = null;
            captureHandler = null;
        }
        if (current == this) {
            current = null;
            if (listener != null) listener.onServiceState(false, "stopped");
        }
        super.onDestroy();
    }

    private void cleanupSession() {
        handler.removeCallbacks(retryGap);
        retryOf = null;
        handler.removeCallbacks(refresh);
        handler.removeCallbacks(analysisTimeout);
        pendingFrameId = null;
        autoStarted = autoEnabled = automaticRequest = false;
        handler.removeCallbacks(captureWatchdog);
        synchronized (frameLock) {
            captureRequested = false;
            frameInFlight = false;
        }
        ImageReader old = reader;
        reader = null;
        if (display != null) {
            try {
                display.release();
            } catch (RuntimeException error) {
                Log.w(TAG, "Failed to release display", error);
            }
            display = null;
        }
        retireReader(old);
        if (projection != null) {
            if (projectionCallback != null) {
                projection.unregisterCallback(projectionCallback);
                projectionCallback = null;
            }
            try {
                projection.stop();
            } catch (Exception ignored) {
                // Already stopped by the system.
            }
            projection = null;
        }
        removeOverlayViews();
        ball = null;
        ballLabel = null;
        openButton = autoButton = null;
        detailScroll = null;
        panel = null;
        collapsedText = expandedText = warningText = "";
        expanded = false;
    }

    private void stopSelfAndCleanup(String reason) {
        cleanupSession();
        if (current == this) current = null;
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
        return Math.max(0, Math.min(value, screenWidth - dp(52)));
    }

    private int clampY(int value) {
        return Math.max(0, Math.min(value, screenHeight - dp(52)));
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
        panelParams.x = Math.max(0, Math.min(ballParams.x, screenWidth - panelParams.width));
        panelParams.y = Math.max(0, Math.min(ballParams.y + dp(60), screenHeight - panelHeight - dp(8)));
        safeUpdate(panel, panelParams);
    }
}
