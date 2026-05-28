package kr.pins.spots

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.net.URISyntaxException

class MainActivity : FlutterActivity() {
    private val KCP_CHANNEL = "spots/kcp"

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            KCP_CHANNEL,
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "launchIntent" -> {
                    val url = call.argument<String>("url")
                    if (url.isNullOrEmpty()) {
                        result.error("INVALID_ARG", "url is null/empty", null)
                        return@setMethodCallHandler
                    }
                    result.success(launchIntentUrl(url))
                }
                else -> result.notImplemented()
            }
        }
    }

    /**
     * KCP 본인인증 WebView 에서 통신사 PASS 진입 시 호출되는 intent:// scheme URL 처리.
     *
     *   intent://...#Intent;scheme=ktauthexternalcall;package=com.kt.ktauth;
     *                       S.browser_fallback_url=...;end
     *
     * url_launcher 는 이걸 Uri.parse + ACTION_VIEW 로 던지기만 해서 OS 가
     * "intent" 스킴을 처리할 앱을 못 찾고 조용히 실패 → 실 사용자 PASS 미실행 버그.
     * 여기서 Intent.parseUri 로 파싱해 startActivity, 미설치면 fallback URL 또는 마켓.
     */
    private fun launchIntentUrl(url: String): Boolean {
        return try {
            val intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            // selector 가 남아 있으면 일부 OS 에서 ActivityNotFoundException
            intent.selector = null
            try {
                startActivity(intent)
                true
            } catch (e: ActivityNotFoundException) {
                val fallback = intent.getStringExtra("browser_fallback_url")
                if (!fallback.isNullOrEmpty()) {
                    startActivity(
                        Intent(Intent.ACTION_VIEW, Uri.parse(fallback))
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                    return true
                }
                val pkg = intent.`package`
                if (!pkg.isNullOrEmpty()) {
                    startActivity(
                        Intent(
                            Intent.ACTION_VIEW,
                            Uri.parse("market://details?id=$pkg"),
                        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                    return true
                }
                false
            }
        } catch (e: URISyntaxException) {
            false
        } catch (e: Exception) {
            false
        }
    }

    /**
     * 비 http(s) deep link 가 Flutter 라우터(GoRouter)에 전달되면
     *   Uri.origin → "Bad state: Origin is only applicable to schemes
     *   http and https"
     * 가 던져져 앱이 크래시한다.
     *
     * 우리 앱이 OS deep link 로 받아 GoRouter 에 전파해야 할 URI 는 http/https
     * 뿐이다 — kakao OAuth 콜백(kakao{appKey}://oauth)은 카카오 SDK 의
     * AuthCodeCustomTabsActivity 가 자체 처리, KCP 본인인증 콜백
     * (spots://kcp-cert)은 WebView NavigationDelegate 내부에서만 처리,
     * Facebook deferred deep link (spots://home?al_applink_data=...)는
     * 우리 앱에서 처리하지 않는다.
     *
     * 따라서 http/https 외 스킴은 intent.data 를 비워 Flutter 측에 라우트
     * 변경 신호가 가지 않게 한다.
     */
    private fun sanitizeIntent(source: Intent): Intent {
        val scheme = source.data?.scheme ?: return source
        if (scheme == "http" || scheme == "https") return source
        return Intent(source).apply { data = null }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        intent = sanitizeIntent(intent)
        super.onCreate(savedInstanceState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(sanitizeIntent(intent))
    }
}
