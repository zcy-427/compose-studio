package studio.compose.access;

import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.web.SecurityFilterChain;

@Configuration
class Security {
    @Bean
    SecurityFilterChain chain(HttpSecurity http, Access access) throws Exception {
        // Keep Spring's session-bound CSRF filter enabled, including login and logout.
        return http
            .logout(AbstractHttpConfigurer::disable)
            .requestCache(AbstractHttpConfigurer::disable)
            // Monaco positions lines with style attributes and generates theme stylesheets.
            // Scripts, workers and connections still inherit the same-origin default.
            .headers(h -> h.contentSecurityPolicy(c -> c.policyDirectives(
                "default-src 'self'; style-src 'self' 'unsafe-inline'; " +
                "frame-ancestors 'none'; base-uri 'none'; object-src 'none'")))
            .exceptionHandling(e -> e
                .authenticationEntryPoint((req, res, ex) -> reject(res, 401))
                .accessDeniedHandler((req, res, ex) -> reject(res, 403)))
            .authorizeHttpRequests(a -> a
                .requestMatchers("/", "/index.html", "/assets/**", "/api/v1/session")
                    .access((auth, ctx) -> new AuthorizationDecision(access.permitsEntry(ctx.getRequest())))
                .anyRequest().access((auth, ctx) -> new AuthorizationDecision(access.granted(ctx.getRequest()))))
            .build();
    }

    private void reject(HttpServletResponse response, int status) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        response.getWriter().write("{\"code\":\"ACCESS_REQUIRED\"}");
    }
}
