package dev.hermes.remote

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener
import java.util.Locale

class HermesNotificationModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val manager = NotificationManagerCompat.from(context)
  private val permissionRequests = mutableListOf<Promise>()

  override fun getName(): String = "HermesNotifications"

  private fun hasRuntimePermission(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      ContextCompat.checkSelfPermission(reactApplicationContext, Manifest.permission.POST_NOTIFICATIONS) ==
        PackageManager.PERMISSION_GRANTED

  private fun canNotify(): Boolean = hasRuntimePermission() && manager.areNotificationsEnabled()

  @ReactMethod
  fun hasNotificationPermission(promise: Promise) {
    promise.resolve(canNotify())
  }

  @ReactMethod
  fun requestNotificationPermission(promise: Promise) {
    UiThreadUtil.runOnUiThread {
      if (hasRuntimePermission()) {
        promise.resolve(canNotify())
        return@runOnUiThread
      }
      val activity = reactApplicationContext.currentActivity as? PermissionAwareActivity
      if (activity == null) {
        promise.resolve(false)
        return@runOnUiThread
      }
      permissionRequests.add(promise)
      if (permissionRequests.size > 1) return@runOnUiThread
      try {
        activity.requestPermissions(
          arrayOf(Manifest.permission.POST_NOTIFICATIONS),
          PERMISSION_REQUEST,
          PermissionListener { requestCode, _, _ ->
            if (requestCode != PERMISSION_REQUEST) {
              false
            } else {
              val granted = canNotify()
              permissionRequests.forEach { it.resolve(granted) }
              permissionRequests.clear()
              true
            }
          },
        )
      } catch (e: Exception) {
        permissionRequests.forEach { it.reject("notification_permission", e.message, e) }
        permissionRequests.clear()
      }
    }
  }

  private fun createChannels() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val indonesian = Locale.getDefault().language in listOf("id", "in")
    val inputName = if (indonesian) "Perlu jawaban" else "Input needed"
    val doneName = if (indonesian) "Proses selesai" else "Process complete"
    reactApplicationContext.getSystemService(NotificationManager::class.java)?.createNotificationChannels(
      listOf(
        NotificationChannel(INPUT_NEEDED, inputName, NotificationManager.IMPORTANCE_HIGH),
        NotificationChannel(PROCESS_DONE, doneName, NotificationManager.IMPORTANCE_DEFAULT),
      ),
    )
  }

  @SuppressLint("MissingPermission")
  @ReactMethod
  fun showLocalNotification(payload: ReadableMap, promise: Promise) {
    if (!canNotify()) {
      promise.resolve(false)
      return
    }
    try {
      val id = requireNotNull(payload.getString("id"))
      val channel = requireNotNull(payload.getString("channel"))
      require(channel == INPUT_NEEDED || channel == PROCESS_DONE)
      val deepLink = Uri.parse(requireNotNull(payload.getString("deepLink")))
      require(deepLink.scheme == "hermesremote" && deepLink.host == "session" && deepLink.pathSegments.size == 2)
      val intent = Intent(Intent.ACTION_VIEW, deepLink, reactApplicationContext, MainActivity::class.java).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      }
      val pendingIntent = PendingIntent.getActivity(
        reactApplicationContext,
        id.hashCode(),
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val body = payload.getString("body").orEmpty()
      createChannels()
      val notification = NotificationCompat.Builder(reactApplicationContext, channel)
        .setSmallIcon(R.drawable.ic_stat_hermes)
        .setColor(0xFF4C8DFF.toInt())
        .setCategory(if (channel == INPUT_NEEDED) NotificationCompat.CATEGORY_MESSAGE else NotificationCompat.CATEGORY_STATUS)
        .setContentTitle(payload.getString("title"))
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setContentIntent(pendingIntent)
        .setOnlyAlertOnce(true)
        .setAutoCancel(true)
        .setPriority(if (channel == INPUT_NEEDED) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
        .build()
      manager.notify(id, NOTIFICATION_ID, notification)
      promise.resolve(true)
    } catch (e: SecurityException) {
      promise.resolve(false)
    } catch (e: Exception) {
      promise.reject("notification_show", e.message, e)
    }
  }

  @ReactMethod
  fun cancelLocalNotification(id: String, promise: Promise) {
    manager.cancel(id, NOTIFICATION_ID)
    promise.resolve(null)
  }

  @ReactMethod
  fun cancelAllLocalNotifications(promise: Promise) {
    manager.cancelAll()
    promise.resolve(null)
  }

  private companion object {
    const val INPUT_NEEDED = "input_needed"
    const val PROCESS_DONE = "process_done"
    const val PERMISSION_REQUEST = 4205
    const val NOTIFICATION_ID = 1
  }
}
