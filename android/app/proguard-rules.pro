# Preserve stack trace line numbers in release builds.
-keepattributes SourceFile,LineNumberTable
-keepattributes Signature,InnerClasses,EnclosingMethod,RuntimeVisibleAnnotations,RuntimeVisibleParameterAnnotations

# Type-safe Navigation Compose routes (route class names & fields become nav graph argument keys).
-keep,includedescriptorclasses class com.noresign.paboot.navigation.AppRoutes { *; }
-keep,includedescriptorclasses class com.noresign.paboot.navigation.AppRoutes$* { *; }

# Retrofit service interface & wire DTOs (kotlinx.serialization + generic suspend signatures).
-keep interface com.noresign.paboot.network.daemon.PabootApi { *; }
-keep class com.noresign.paboot.network.daemon.dto.** { *; }
-keep class com.noresign.paboot.network.asr.** { *; }
-keep class com.noresign.paboot.network.llm.** { *; }
-keep class com.noresign.paboot.network.http.ApiErrorBody { *; }
-keep class com.noresign.paboot.network.http.ApiErrorBody$* { *; }
-keep class com.noresign.paboot.updater.UpdateManifest { *; }
-keep class com.noresign.paboot.updater.UpdateManifest$* { *; }

# kotlinx.serialization generated serializers & polymorphic descriptors.
-keepclassmembers class * {
    @kotlinx.serialization.SerialName <fields>;
}
-keep,includedescriptorclasses class com.noresign.paboot.**$$serializer { *; }
-keepclassmembers class com.noresign.paboot.** {
    *** Companion;
}
-keepclasseswithmembers class com.noresign.paboot.** {
    kotlinx.serialization.KSerializer serializer(...);
}

# MMKV JNI bridge.
-keep class com.tencent.mmkv.** { *; }
