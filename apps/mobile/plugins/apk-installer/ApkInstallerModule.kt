package dev.hermes.remote

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class ApkInstallerModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  private val executor = Executors.newSingleThreadExecutor()

  override fun getName(): String = "HermesApkInstaller"

  private fun isTrustedGitHubUrl(rawUrl: String): Boolean {
    val uri = Uri.parse(rawUrl)
    if (!"https".equals(uri.scheme, ignoreCase = true)) return false
    val host = uri.host?.lowercase() ?: return false
    return host == "github.com" ||
      host == "api.github.com" ||
      host.endsWith(".github.com") ||
      host.endsWith(".githubusercontent.com") ||
      host.endsWith(".githubassets.com")
  }

  private fun sanitizeFileName(raw: String): String {
    val base = raw.replace(Regex("[^a-zA-Z0-9._-]"), "_")
    return if (base.endsWith(".apk", ignoreCase = true)) base else "$base.apk"
  }

  private fun emitProgress(received: Long, total: Long) {
    val ctx = reactApplicationContext
    if (!ctx.hasActiveReactInstance()) return
    val payload = Arguments.createMap().apply {
      putDouble("receivedBytes", received.toDouble())
      putDouble("totalBytes", total.toDouble())
      val pct = if (total > 0) Math.min(100, ((received * 100L) / total).toInt()) else -1
      putInt("percent", pct)
    }
    ctx
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("HermesApkDownloadProgress", payload)
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by React Native NativeEventEmitter
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by React Native NativeEventEmitter
  }

  @ReactMethod
  fun getInstalledVersion(promise: Promise) {
    try {
      val pm = reactApplicationContext.packageManager
      val pkgName = reactApplicationContext.packageName
      val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(0))
      } else {
        @Suppress("DEPRECATION")
        pm.getPackageInfo(pkgName, 0)
      }
      val map = Arguments.createMap().apply {
        putString("versionName", info.versionName ?: "0.0.0")
        putDouble("versionCode", PackageInfoCompat.getLongVersionCode(info).toDouble())
      }
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("version_error", e.message, e)
    }
  }

  @ReactMethod
  fun canRequestPackageInstalls(promise: Promise) {
    try {
      val allowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
        reactApplicationContext.packageManager.canRequestPackageInstalls()
      promise.resolve(allowed)
    } catch (e: Exception) {
      promise.reject("perm_error", e.message, e)
    }
  }

  @ReactMethod
  fun openInstallPermissionSettings(promise: Promise) {
    try {
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(
          Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
          Uri.parse("package:${reactApplicationContext.packageName}"),
        )
      } else {
        Intent(Settings.ACTION_SECURITY_SETTINGS)
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      reactApplicationContext.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("settings_error", e.message, e)
    }
  }

  @ReactMethod
  fun downloadApk(urlString: String, fileName: String, promise: Promise) {
    if (!isTrustedGitHubUrl(urlString)) {
      promise.reject("untrusted_url", "Hanya URL HTTPS resmi GitHub Releases yang diizinkan.")
      return
    }

    executor.execute {
      var conn: HttpURLConnection? = null
      try {
        var currentUrl = urlString
        var redirects = 0
        while (redirects < 6) {
          if (!isTrustedGitHubUrl(currentUrl)) {
            throw SecurityException("Redirect menuju domain tidak tepercaya: $currentUrl")
          }
          conn?.disconnect()
          val connection = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = 20000
            readTimeout = 60000
            setRequestProperty("Accept", "application/octet-stream")
            setRequestProperty("User-Agent", "HermesRemote-Android")
          }
          conn = connection
          val code = connection.responseCode
          if (code in 300..399) {
            val location = connection.getHeaderField("Location")
              ?: throw IllegalStateException("Redirect tanpa header Location (HTTP $code)")
            currentUrl = URL(URL(currentUrl), location).toString()
            redirects += 1
            continue
          }
          if (code !in 200..299) {
            throw IllegalStateException("Gagal mengunduh APK (HTTP $code)")
          }
          break
        }

        val finalConn = conn ?: throw IllegalStateException("Koneksi gagal dibuat")
        if (finalConn.responseCode !in 200..299) {
          throw IllegalStateException("Terlalu banyak redirect saat mengunduh APK")
        }

        val updatesDir = File(reactApplicationContext.cacheDir, "apk-updates").apply { mkdirs() }
        updatesDir.listFiles()?.forEach { oldFile ->
          if (oldFile.isFile) oldFile.delete()
        }

        val safeName = sanitizeFileName(fileName)
        val partFile = File(updatesDir, "$safeName.part")
        val targetFile = File(updatesDir, safeName)
        val totalBytes = finalConn.contentLengthLong
        var receivedBytes = 0L
        var lastEmitAt = 0L
        var lastPct = -1

        emitProgress(0L, totalBytes)
        BufferedInputStream(finalConn.inputStream, 65536).use { input ->
          FileOutputStream(partFile).use { output ->
            val buffer = ByteArray(65536)
            val magic = ByteArray(4)
            var magicLen = 0
            while (true) {
              val read = input.read(buffer)
              if (read < 0) break
              if (read == 0) continue
              if (magicLen < 4) {
                val copyCount = minOf(4 - magicLen, read)
                System.arraycopy(buffer, 0, magic, magicLen, copyCount)
                magicLen += copyCount
              }
              output.write(buffer, 0, read)
              receivedBytes += read
              val now = System.currentTimeMillis()
              val pct = if (totalBytes > 0) ((receivedBytes * 100L) / totalBytes).toInt() else -1
              if (now - lastEmitAt >= 120 || pct != lastPct) {
                emitProgress(receivedBytes, totalBytes)
                lastEmitAt = now
                lastPct = pct
              }
            }
            if (magicLen < 4 || magic[0] != 0x50.toByte() || magic[1] != 0x4B.toByte()) {
              throw IllegalStateException("Berkas yang diunduh bukan paket APK yang valid.")
            }
          }
        }

        if (receivedBytes < 262144L) {
          partFile.delete()
          throw IllegalStateException("Ukuran APK terlalu kecil ($receivedBytes byte).")
        }
        if (targetFile.exists()) targetFile.delete()
        if (!partFile.renameTo(targetFile)) {
          throw IllegalStateException("Gagal menyimpan file APK ke cache.")
        }

        emitProgress(receivedBytes, if (totalBytes > 0) totalBytes else receivedBytes)
        promise.resolve(targetFile.absolutePath)
      } catch (e: Exception) {
        promise.reject("download_failed", e.message ?: "Download failed", e)
      } finally {
        conn?.disconnect()
      }
    }
  }

  @ReactMethod
  fun installApk(filePath: String, promise: Promise) {
    try {
      val updatesDir = File(reactApplicationContext.cacheDir, "apk-updates").canonicalFile
      val apkFile = File(filePath).canonicalFile
      if (!apkFile.path.startsWith(updatesDir.path) || !apkFile.exists()) {
        promise.reject("missing_apk", "Berkas APK pembaruan tidak ditemukan.")
        return
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        !reactApplicationContext.packageManager.canRequestPackageInstalls()
      ) {
        val settingsIntent = Intent(
          Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
          Uri.parse("package:${reactApplicationContext.packageName}"),
        ).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactApplicationContext.startActivity(settingsIntent)
        promise.resolve("needs_permission")
        return
      }

      val authority = "${reactApplicationContext.packageName}.apkprovider"
      val contentUri = FileProvider.getUriForFile(reactApplicationContext, authority, apkFile)
      val installIntent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(contentUri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      reactApplicationContext.startActivity(installIntent)
      promise.resolve("launched")
    } catch (e: Exception) {
      promise.reject("install_failed", e.message ?: "Failed to launch installer", e)
    }
  }
}
