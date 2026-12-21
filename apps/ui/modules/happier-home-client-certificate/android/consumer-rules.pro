-keep,allowoptimization class com.facebook.react.modules.network.OkHttpClientProvider {
    public static void configureHomeCertificateLoopback(okhttp3.OkHttpClient$Builder);
}
-keepclasseswithmembers,includedescriptorclasses class dev.happier.homecertificate.HomeCertificateForwarder {
    native <methods>;
}
-keepclassmembers class dev.happier.homecertificate.HomeCertificateSigner {
    byte[] sign(byte[], int);
    boolean isDirect(java.lang.String);
    void endpointClosed(java.lang.String);
}
